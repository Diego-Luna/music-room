import 'dart:async';
import 'package:flutter/material.dart';
import 'package:socket_io_client/socket_io_client.dart' as io;
import 'package:music_room_app/models/track.dart';
import 'package:music_room_app/config/api_config.dart';
import 'package:music_room_app/config/client_device_info.dart';
import 'package:music_room_app/config/token_storage.dart';
import 'package:music_room_app/core/services/connectivity_sync_manager.dart';
import 'package:music_room_app/providers/events_provider.dart';
import 'package:music_room_app/providers/auth_provider.dart';
import 'package:music_room_app/providers/playlists_provider.dart';
import 'package:music_room_app/providers/rooms_provider.dart';
import 'package:music_room_app/providers/player_provider.dart';
import 'package:music_room_app/providers/friends_provider.dart';
import 'package:music_room_app/providers/notifications_provider.dart';
import 'package:music_room_app/core/globals.dart';
import 'package:music_room_app/core/routing/app_router.dart';
import 'package:music_room_app/core/routing/route_names.dart';

// * Central provider for managing WebSocket connection and forwarding events
class SocketProvider extends ChangeNotifier {
  late io.Socket _socket;
  final bool _ownsSocket;
  final AuthProvider _authProvider;
  final FriendsProvider _friendsProvider;
  final NotificationsProvider _notificationsProvider;
  final ConnectivitySyncManager? _syncManager;
  final List<void Function()> _eventBuffer = [];
  bool _disposed = false;
  late final EventsProvider _eventsProvider;
  late final PlaylistsProvider _playlistsProvider;
  late final RoomsProvider _roomsProvider;
  late final PlayerProvider _playerProvider;
  final TokenStorage _tokenStorage = TokenStorage();

  @visibleForTesting
  List<void Function()> get eventBufferForTest => _eventBuffer;

  @visibleForTesting
  int get bufferedEventCount => _eventBuffer.length;

  // * Id of the room whose detail page is currently open (set via
  // * join/leaveRoom by the detail pages). Lets us pop the user out only when
  // * they are kicked from the room they are actually looking at.
  String? _currentRoomId;

  // * Emits a roomId whenever that room's membership changes (a member is
  // * removed or has their role changed). The open members sheet listens to
  // * this to reload itself live, scoped to its own room.
  final StreamController<String> _roomMembersChangedController =
      StreamController<String>.broadcast();
  Stream<String> get roomMembersChanged => _roomMembersChangedController.stream;

  bool get isConnected => _socket.connected;

  SocketProvider({
    required AuthProvider authProvider,
    required EventsProvider eventsProvider,
    required PlaylistsProvider playlistsProvider,
    required RoomsProvider roomsProvider,
    required PlayerProvider playerProvider,
    required FriendsProvider friendsProvider,
    required NotificationsProvider notificationsProvider,
    ConnectivitySyncManager? syncManager,
    io.Socket? socket,
  }) : _authProvider = authProvider,
       _friendsProvider = friendsProvider,
       _notificationsProvider = notificationsProvider,
       _syncManager = syncManager,
       _ownsSocket = socket == null {
    _eventsProvider = eventsProvider;
    _playlistsProvider = playlistsProvider;
    _roomsProvider = roomsProvider;
    _playerProvider = playerProvider;
    _wasSignedIn = authProvider.signedIn;
    _authProvider.addListener(_onAuthChanged);
    _syncManager?.isSyncingNotifier.addListener(_onSyncStatusChanged);
    _initializeSocket(socket);
  }

  /// Rebuild the Socket.IO client against [ApiConfig.wsUrl] (V.5 URL change).
  Future<void> reconnectToBackend() async {
    if (!_ownsSocket) return;
    _socket.disconnect();
    _socket.dispose();
    _initializeSocket(null);
    notifyListeners();
  }

  bool _wasSignedIn = false;
  bool _isConnecting = false;

  // * Retrieve token + V.6 device tags, inject into Socket.IO handshake, connect.
  Future<void> _connectSocket() async {
    if (_socket.connected || _isConnecting) return;
    _isConnecting = true;
    try {
      final token = await _authProvider.accessToken;
      final auth = <String, dynamic>{};
      if (token != null) auth['token'] = token;

      // * V.6 tags: extraHeaders work on mobile; auth map is required on web
      //   (browsers block custom WebSocket handshake headers).
      try {
        final deviceId = await _tokenStorage.getOrCreateDeviceId();
        final info = await ClientDeviceInfo.resolve(deviceId: deviceId);
        auth.addAll(info.asSocketAuth());
        _socket.io.options?['extraHeaders'] = info.asHttpHeaders();
      } catch (_) {
        // Best-effort — connection must not fail because of device info.
      }

      try {
        _socket.auth = auth;
      } catch (_) {
        // Best-effort for mock sockets in tests.
      }
      _socket.io.options?['auth'] = auth;
      if (token != null) {
        _socket.io.options?['query'] = {'token': token};
      }
      _socket.connect();
      // * Fetch notifications on connection/login to populate the badge count immediately.
      _notificationsProvider.fetchNotifications();
    } finally {
      _isConnecting = false;
    }
  }

  void _onAuthChanged() {
    final isSignedIn = _authProvider.signedIn;
    if (isSignedIn) {
      _wasSignedIn = true;
      if (!_socket.connected) {
        _connectSocket();
      }
    } else if (!isSignedIn && _wasSignedIn) {
      _wasSignedIn = false;
      _currentRoomId = null;
      _eventBuffer.clear();
      _socket.disconnect();
    }
  }

  void _onSyncStatusChanged() {
    if (_syncManager?.isSyncing == false) {
      _flushEventBuffer();
    }
  }

  void _flushEventBuffer() {
    while (_eventBuffer.isNotEmpty) {
      final handler = _eventBuffer.removeAt(0);
      try {
        handler();
      } catch (e) {
        debugPrint('[SocketProvider] Error running buffered socket event: $e');
      }
    }
  }

  void _handleIncomingEvent(void Function() handler) {
    if (_disposed) return;
    if (_syncManager?.isSyncing == true) {
      _eventBuffer.add(handler);
    } else {
      handler();
    }
  }

  void _initializeSocket(io.Socket? injectedSocket) {
    // ! Connect to backend WebSocket endpoint defined in ApiConfig
    _socket =
        injectedSocket ??
        io.io(ApiConfig.wsUrl, <String, dynamic>{
          'transports': ['websocket'],
          'autoConnect': false,
        });

    _socket.on('connect', (_) {
      // * Connected – re-subscribe to active room if the user entered before
      //   connect finished or after a reconnect, then notify listeners.
      debugPrint('[SocketProvider] Connected to WebSocket server');
      if (_currentRoomId != null) {
        _socket.emit('room:join', {'roomId': _currentRoomId});
      }
      notifyListeners();
    });

    _socket.on('connect_error', (data) {
      debugPrint('[SocketProvider] Connect error: $data');
    });

    _socket.on('disconnect', (reason) {
      debugPrint('[SocketProvider] Disconnected: $reason');
      notifyListeners();
    });

    _socket.on('auth:error', (data) {
      debugPrint('[SocketProvider] auth:error received: $data');
      if (_authProvider.signedIn && !_disposed) {
        Future.delayed(const Duration(seconds: 2), () {
          if (!_disposed && _authProvider.signedIn && !_socket.connected) {
            _connectSocket();
          }
        });
      }
    });

    // * Realtime notification/friends events
    _socket.on('friend:request:new', (_) {
      _handleIncomingEvent(() {
        _notificationsProvider.fetchNotifications();
        _showNotificationSnackBar(
          'New friend request received!',
          openRequests: true,
        );
      });
    });
    _socket.on('friend:request:accepted', (_) {
      _handleIncomingEvent(() {
        _notificationsProvider.fetchNotifications();
        _friendsProvider.fetchFriendsData();
        _showNotificationSnackBar('Friend request accepted!');
      });
    });
    _socket.on('friend:request:declined', (_) {
      _handleIncomingEvent(() {
        _notificationsProvider.fetchNotifications();
        _friendsProvider.fetchFriendsData();
      });
    });
    _socket.on('friend:request:canceled', (_) {
      _handleIncomingEvent(() {
        _notificationsProvider.fetchNotifications();
        _friendsProvider.fetchFriendsData();
      });
    });
    _socket.on('friend:removed', (_) {
      _handleIncomingEvent(() {
        _notificationsProvider.fetchNotifications();
        _friendsProvider.fetchFriendsData();
      });
    });
    _socket.on('invitation:new', (data) {
      _handleIncomingEvent(() {
        _notificationsProvider.fetchNotifications();
        String roomSuffix = '';
        if (data is Map && data['roomName'] != null) {
          roomSuffix = ' to join ${data['roomName']}';
        }
        _showNotificationSnackBar(
          'New room invitation received$roomSuffix!',
          openRequests: true,
        );
      });
    });
    _socket.on('invitation:declined', (_) {
      _handleIncomingEvent(() {
        _notificationsProvider.fetchNotifications();
      });
    });
    _socket.on('invitation:revoked', (_) {
      _handleIncomingEvent(() {
        _notificationsProvider.fetchNotifications();
      });
    });

    // * Playlist events
    _socket.on('playlist:item-added', (data) {
      _handleIncomingEvent(() {
        final track = _trackFromJson(data);
        _playlistsProvider.handleTrackAdded(track);
      });
    });
    _socket.on('playlist:item-moved', (data) {
      _handleIncomingEvent(() {
        final roomId = data['roomId'] as String? ?? '';
        final trackId = data['trackId'] as String? ?? '';
        final position = data['position'] as String? ?? '';
        _playlistsProvider.handleTrackMoved(roomId, trackId, position);
      });
    });
    _socket.on('playlist:item-removed', (data) {
      _handleIncomingEvent(() {
        final trackId = data['trackId'] as String? ?? '';
        _playlistsProvider.handleTrackRemoved(trackId);
      });
    });

    // * Vote room events (forward to EventsProvider)
    _socket.on('track:added', (data) {
      _handleIncomingEvent(() {
        final track = _trackFromJson(data);
        _eventsProvider.handleTrackAdded(track);
      });
    });
    _socket.on('track:voted', (data) {
      _handleIncomingEvent(() {
        final trackId = data['trackId'] as String? ?? '';
        final score = data['score'] as int? ?? 0;
        final votes = data['votesCount'] as int? ?? 0; // currently unused
        _eventsProvider.handleTrackVoted(trackId, score, votes);
      });
    });

    // * Room membership events
    _socket.on('member:joined', (data) {
      _handleIncomingEvent(() {
        final roomId = data['roomId'] as String? ?? '';
        final userId = data['userId'] as String? ?? '';
        _roomsProvider.handleMemberJoined(roomId, userId);
      });
    });
    _socket.on('member:left', (data) {
      _handleIncomingEvent(() {
        final roomId = data['roomId'] as String? ?? '';
        final userId = data['userId'] as String? ?? '';
        _roomsProvider.handleMemberLeft(roomId, userId);
      });
    });
    _socket.on('member:removed', (data) {
      _handleIncomingEvent(() {
        final roomId = data['roomId'] as String? ?? '';
        final userId = data['userId'] as String? ?? '';
        _roomsProvider.handleMemberLeft(roomId, userId);
        if (roomId.isNotEmpty) _roomMembersChangedController.add(roomId);
      });
    });
    _socket.on('member:role-changed', (data) {
      _handleIncomingEvent(() {
        final roomId = data['roomId'] as String? ?? '';
        if (roomId.isNotEmpty) _roomMembersChangedController.add(roomId);
      });
    });

    // * We were removed from a room (kicked by an admin, or the room was
    // * deleted by its owner). Drop it from both lists + the inbox, and if we
    // * are currently inside that very room, leave the now-dead detail screen.
    _socket.on('room:kicked', (data) {
      _handleIncomingEvent(() {
        String roomId = '';
        String roomName = '';
        if (data is Map) {
          roomId = data['roomId'] as String? ?? '';
          roomName = data['roomName'] as String? ?? '';
        }
        _playlistsProvider.fetchPlaylists();
        _eventsProvider.fetchEvents();
        _notificationsProvider.fetchNotifications();
        final wasInside = roomId.isNotEmpty && _currentRoomId == roomId;
        if (roomId.isNotEmpty) leaveRoom(roomId);
        if (wasInside) {
          final router = AppRouter.router;
          if (router.canPop()) router.pop();
        }
        _showRoomKickedSnackBar(roomName);
      });
    });

    _socket.on('room:created', (_) {
      _handleIncomingEvent(() {
        _eventsProvider.fetchEvents(force: true);
        _playlistsProvider.fetchPlaylists(force: true);
      });
    });
    _socket.on('room:deleted', (data) {
      _handleIncomingEvent(() {
        String roomId = '';
        String roomName = '';
        if (data is Map) {
          roomId = data['roomId'] as String? ?? '';
          roomName = data['name'] as String? ?? '';
        }
        _eventsProvider.fetchEvents(force: true);
        _playlistsProvider.fetchPlaylists(force: true);
        final wasInside = roomId.isNotEmpty && _currentRoomId == roomId;
        if (roomId.isNotEmpty) leaveRoom(roomId);
        if (wasInside) {
          final router = AppRouter.router;
          if (router.canPop()) router.pop();
          final suffix = roomName.isNotEmpty ? ' "$roomName"' : '';
          _showPlainSnackBar('This room$suffix is no longer available');
        }
      });
    });

    // * Playback (vote queue progression). The back drives "now playing" via
    // * track:nowPlaying; delegated play/pause/next/volume arrive via
    // * playback:command (handled by the delegation feature, T9).
    // * The old playbackPaused/Skipped/VolumeChanged events are gone — the
    // * Deezer/relay back never emits them.
    _socket.on('track:nowPlaying', (data) {
      _handleIncomingEvent(() {
        final map = data is Map ? data : null;
        final roomId = map?['roomId'] as String?;
        final rawTrack = map?['track'];
        if (roomId != null) {
          final trackId = rawTrack is Map ? rawTrack['id'] as String? : null;
          final startedRaw = map?['startedAt'] as String?;
          _eventsProvider.handleNowPlaying(
            roomId,
            trackId,
            startedAt: startedRaw == null
                ? null
                : DateTime.tryParse(startedRaw),
          );
          _eventsProvider.fetchEvents(force: true);
        }
        // * The preview is only heard while that event page is open.
        if (roomId == null || _currentRoomId != roomId) return;
        if (rawTrack == null) {
          _playerProvider.handlePlaybackPaused();
          return;
        }
        final track = _trackFromJson(rawTrack);
        _playerProvider.handlePlaybackPlayed(track, voteRoomId: roomId);
      });
    });

    _socket.on('playback:state', (data) {
      _handleIncomingEvent(() {
        if (data is! Map) return;
        final roomId = data['roomId'] as String?;
        if (roomId == null) return;
        final startedRaw = data['startedAt'] as String?;
        final pausedRaw = data['pausedAt'] as String?;
        _eventsProvider.applyPlayback(
          roomId,
          startedRaw == null ? null : DateTime.tryParse(startedRaw),
          pausedRaw == null ? null : DateTime.tryParse(pausedRaw),
        );
        if (_currentRoomId != roomId) return;
        if (pausedRaw != null) {
          _playerProvider.pause();
        } else {
          _playerProvider.resume();
        }
      });
    });

    _socket.on('playback:command', (data) {
      _handleIncomingEvent(() {
        if (data is Map) {
          _playerProvider.handlePlaybackCommand(
            Map<String, dynamic>.from(data),
          );
        }
      });
    });

    _socket.on('device:delegation:granted', (data) {
      _handleIncomingEvent(() {
        if (data is Map) {
          final deviceId = data['deviceId'] as String?;
          final ownerId = data['ownerId'] as String?;
          if (deviceId != null && ownerId != null) {
            _playerProvider.handleDelegationGranted(deviceId, ownerId);
          }
        }
      });
    });

    _socket.on('device:delegation:revoked', (data) {
      _handleIncomingEvent(() {
        if (data is Map) {
          final deviceId = data['deviceId'] as String?;
          final ownerId = data['ownerId'] as String?;
          if (deviceId != null && ownerId != null) {
            _playerProvider.handleDelegationRevoked(deviceId, ownerId);
          }
        }
      });
    });

    // * Finally, connect if signed in
    if (_authProvider.signedIn) {
      _connectSocket();
    }
  }

  // * Helper to convert raw JSON into a Track model
  Track _trackFromJson(dynamic json) {
    if (json is Map) {
      try {
        return Track.fromJson(Map<String, dynamic>.from(json));
      } catch (_) {}
    }
    // Fallback – create empty placeholder to avoid crashes
    return Track(
      id: (json is Map ? json['id'] : null) ?? 'unknown',
      providerId: (json is Map ? json['providerId'] : null) ?? '',
      title: (json is Map ? json['title'] : null) ?? '',
      artist: (json is Map ? json['artist'] : null) ?? '',
      durationMs: (json is Map ? json['durationMs'] : null) ?? 0,
    );
  }

  // * Room Presence Controls
  void joinRoom(String roomId) {
    _currentRoomId = roomId;
    if (isConnected) {
      _socket.emit('room:join', {'roomId': roomId});
    }
  }

  void leaveRoom(String roomId) {
    if (_currentRoomId == roomId) _currentRoomId = null;
    if (isConnected) {
      _socket.emit('room:leave', {'roomId': roomId});
    }
  }

  @override
  void dispose() {
    if (_disposed) return;
    _disposed = true;
    _authProvider.removeListener(_onAuthChanged);
    _syncManager?.isSyncingNotifier.removeListener(_onSyncStatusChanged);
    _eventBuffer.clear();
    _roomMembersChangedController.close();
    _socket.disconnect();
    if (_ownsSocket) _socket.dispose();
    super.dispose();
  }

  void disposeSocket() {
    dispose();
  }

  // * Informational snackbar (no "View" action) shown when we are removed
  // * from a room — the room no longer exists for us, so there is nowhere to
  // * navigate to.
  void _showPlainSnackBar(String message) {
    final context = rootScaffoldMessengerKey.currentContext;
    if (context == null) return;
    final theme = Theme.of(context);
    rootScaffoldMessengerKey.currentState?.hideCurrentSnackBar();
    rootScaffoldMessengerKey.currentState?.showSnackBar(
      SnackBar(
        content: Text(
          message,
          style: TextStyle(
            color: theme.colorScheme.onSecondaryContainer,
            fontWeight: FontWeight.w500,
          ),
        ),
        backgroundColor: theme.colorScheme.secondaryContainer,
        duration: const Duration(seconds: 4),
        behavior: SnackBarBehavior.floating,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      ),
    );
  }

  void _showRoomKickedSnackBar(String roomName) {
    final context = rootScaffoldMessengerKey.currentContext;
    if (context == null) return;
    final theme = Theme.of(context);
    final suffix = roomName.isNotEmpty ? ' "$roomName"' : '';
    rootScaffoldMessengerKey.currentState?.hideCurrentSnackBar();
    rootScaffoldMessengerKey.currentState?.showSnackBar(
      SnackBar(
        content: Text(
          'You were removed from$suffix',
          style: TextStyle(
            color: theme.colorScheme.onSecondaryContainer,
            fontWeight: FontWeight.w500,
          ),
        ),
        backgroundColor: theme.colorScheme.secondaryContainer,
        duration: const Duration(seconds: 4),
        behavior: SnackBarBehavior.floating,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      ),
    );
  }

  // * Helper to show in-app notification snackbars globally
  void _showNotificationSnackBar(String message, {bool openRequests = false}) {
    final context = rootScaffoldMessengerKey.currentContext;
    final messenger = rootScaffoldMessengerKey.currentState;
    if (context == null || messenger == null) return;

    final theme = Theme.of(context);

    // Drop any snackbar still on screen or waiting, so a new one replaces it.
    messenger.clearSnackBars();
    messenger.showSnackBar(
      SnackBar(
        content: Text(
          message,
          style: TextStyle(
            color: theme.colorScheme.onSecondaryContainer,
            fontWeight: FontWeight.w500,
          ),
        ),
        backgroundColor: theme.colorScheme.secondaryContainer,
        duration: const Duration(seconds: 4),
        persist: false,
        behavior: SnackBarBehavior.floating,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
        action: openRequests
            ? SnackBarAction(
                textColor: theme.colorScheme.primary,
                label: 'View',
                onPressed: () {
                  _friendsProvider.setView(FriendsView.requests);
                  AppRouter.router.go(routeFriends);
                },
              )
            : null,
      ),
    );
  }
}
