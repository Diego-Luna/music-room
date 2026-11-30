import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:music_room_app/core/theme/app_theme.dart';
import 'package:music_room_app/core/animations/fade_animation.dart';
import 'package:music_room_app/core/animations/neumorphic_interactive_container.dart';
import 'package:music_room_app/pages/player/widgets/audio_visualizer.dart';
import 'package:music_room_app/pages/player/widgets/player_progress_bar.dart';
import 'package:music_room_app/providers/auth_provider.dart';
import 'package:music_room_app/providers/events_provider.dart';
import 'package:music_room_app/providers/player_provider.dart';
import 'package:music_room_app/core/routing/route_names.dart';
import 'package:music_room_app/core/routing/safe_navigation.dart';
import 'package:music_room_app/models/track.dart';

// * Full-screen player for the track that is already playing.
class PlayerPage extends StatefulWidget {
  const PlayerPage({super.key});

  @override
  State<PlayerPage> createState() => _PlayerPageState();
}

class _PlayerPageState extends State<PlayerPage> {
  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final isMobile = AppBreakpoints.isCompact(context);
    final playerProvider = context.watch<PlayerProvider>();

    final track = playerProvider.currentTrack;
    if (track == null) {
      return const Scaffold(body: Center(child: Text('No track available')));
    }

    return Scaffold(
      backgroundColor: theme.scaffoldBackgroundColor,
      body: SafeArea(
        child: LayoutBuilder(
          builder: (context, constraints) {
            final isCompactHeight = constraints.maxHeight < 680;
            final reservedHeight = isCompactHeight ? 280.0 : 330.0;
            final cardHeight = (constraints.maxHeight - reservedHeight).clamp(
              140.0,
              420.0,
            );

            return Column(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                _PlayerHeader(theme: theme),
                AudioVisualizer(isPlaying: playerProvider.isPlaying),
                const SizedBox(height: AppDimens.xs),
                _PlayerTrackCard(
                  track: track,
                  cardHeight: cardHeight,
                  isMobile: isMobile,
                ),
                _PlayerBottomSection(
                  playerProvider: playerProvider,
                  track: track,
                  isCompactHeight: isCompactHeight,
                  onPlayPause: () =>
                      _handlePlayPause(context, playerProvider, track),
                ),
              ],
            );
          },
        ),
      ),
    );
  }

  Future<void> _handlePlayPause(
    BuildContext context,
    PlayerProvider playerProvider,
    Track track,
  ) async {
    final roomId = playerProvider.voteRoomId;
    if (roomId != null) {
      final events = context.read<EventsProvider>();
      final room = events.roomById(roomId);
      // ! Only control shared room playback while the room actually has an active track.
      if (room?.currentTrackId != null) {
        final userId = context.read<AuthProvider>().user?.id;
        if (!events.controlsPlayback(userId, roomId)) return;
        final pausing = room?.playbackPausedAt == null;
        try {
          await events.toggleRoomPlayback(roomId);
          if (pausing) {
            playerProvider.pause();
          } else {
            playerProvider.resume();
          }
        } catch (e) {
          debugPrint('[PlayerPage] toggleRoomPlayback failed: $e');
          if (!context.mounted) return;
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text(events.error ?? 'Could not change playback.'),
              backgroundColor: Colors.redAccent,
            ),
          );
        }
        return;
      }
    }
    if (playerProvider.isPlaying) {
      playerProvider.pause();
    } else {
      if (playerProvider.currentTrack == null) {
        playerProvider.playTrack(track);
      } else {
        playerProvider.resume();
      }
    }
    if (playerProvider.error != null) {
      final theme = Theme.of(context);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(playerProvider.error!),
          backgroundColor: theme.colorScheme.error,
          duration: const Duration(seconds: 2),
        ),
      );
      playerProvider.clearError();
    }
  }
}

class _PlayerHeader extends StatelessWidget {
  final ThemeData theme;

  const _PlayerHeader({required this.theme});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(
        horizontal: AppDimens.md,
        vertical: AppDimens.sm,
      ),
      child: Row(
        children: [
          NeumorphicInteractiveContainer(
            onTap: () => context.safePop(fallbackRoute: routeHome),
            padding: const EdgeInsets.all(AppDimens.sm),
            decoration: const BoxDecoration(shape: BoxShape.circle),
            child: Icon(
              Icons.keyboard_arrow_down,
              size: 32,
              color: theme.colorScheme.primary,
            ),
          ),
          Expanded(
            child: Text(
              'Now Playing',
              textAlign: TextAlign.center,
              style: theme.textTheme.bodySmall?.copyWith(
                fontWeight: AppTypography.bold,
                letterSpacing: 1.2,
                color: theme.disabledColor,
              ),
            ),
          ),
          // Symmetrical spacer replacing the removed MIDI button
          const SizedBox(width: 48),
        ],
      ),
    );
  }
}

class _PlaybackControls extends StatelessWidget {
  final bool isPlaying;
  final bool sharedRoom;
  final bool hasPrevious;
  final bool hasNext;
  final bool shuffleEnabled;
  final PlaybackRepeat repeatMode;
  final VoidCallback onPrevious;
  final VoidCallback? onPlayPause;
  final VoidCallback onNext;
  final VoidCallback onShuffle;
  final VoidCallback onCycleRepeat;
  final bool isCompact;

  const _PlaybackControls({
    required this.isPlaying,
    required this.sharedRoom,
    required this.hasPrevious,
    required this.hasNext,
    required this.shuffleEnabled,
    required this.repeatMode,
    required this.onPrevious,
    required this.onPlayPause,
    required this.onNext,
    required this.onShuffle,
    required this.onCycleRepeat,
    required this.isCompact,
  });

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final playPadding = isCompact ? AppDimens.md : AppDimens.lg;
    final playIconSize = isCompact ? 38.0 : 48.0;
    final skipSize = isCompact ? 30.0 : 36.0;
    final repeatIcon = repeatMode == PlaybackRepeat.one
        ? Icons.repeat_one_rounded
        : Icons.repeat_rounded;

    return FittedBox(
      fit: BoxFit.scaleDown,
      child: Row(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          if (!sharedRoom)
            _ModeButton(
              tooltip: shuffleEnabled ? 'Shuffle on' : 'Shuffle off',
              icon: Icons.shuffle_rounded,
              active: shuffleEnabled,
              onTap: onShuffle,
            ),
          if (!sharedRoom)
            _SkipButton(
              tooltip: 'Previous',
              icon: Icons.skip_previous_rounded,
              size: skipSize,
              enabled: hasPrevious,
              onTap: onPrevious,
            ),
          NeumorphicInteractiveContainer(
            onTap: onPlayPause,
            margin: const EdgeInsets.symmetric(horizontal: AppDimens.xs),
            padding: EdgeInsets.all(playPadding),
            decoration: const BoxDecoration(shape: BoxShape.circle),
            child: Icon(
              isPlaying ? Icons.pause_rounded : Icons.play_arrow_rounded,
              size: playIconSize,
              color: onPlayPause == null
                  ? theme.disabledColor
                  : theme.colorScheme.primary,
            ),
          ),
          if (!sharedRoom)
            _SkipButton(
              tooltip: 'Next',
              icon: Icons.skip_next_rounded,
              size: skipSize,
              enabled: hasNext,
              onTap: onNext,
            ),
          if (!sharedRoom)
            _ModeButton(
              tooltip: switch (repeatMode) {
                PlaybackRepeat.off => 'Repeat off',
                PlaybackRepeat.all => 'Repeat all',
                PlaybackRepeat.one => 'Repeat one',
              },
              icon: repeatIcon,
              active: repeatMode != PlaybackRepeat.off,
              onTap: onCycleRepeat,
            ),
        ],
      ),
    );
  }
}

class _ModeButton extends StatelessWidget {
  const _ModeButton({
    required this.tooltip,
    required this.icon,
    required this.active,
    required this.onTap,
  });

  final String tooltip;
  final IconData icon;
  final bool active;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Tooltip(
      message: tooltip,
      child: NeumorphicInteractiveContainer(
        onTap: onTap,
        margin: const EdgeInsets.symmetric(horizontal: AppDimens.xs),
        padding: const EdgeInsets.all(AppDimens.sm),
        decoration: const BoxDecoration(shape: BoxShape.circle),
        child: Icon(
          icon,
          size: 22,
          color: active ? theme.colorScheme.primary : theme.disabledColor,
        ),
      ),
    );
  }
}

class _SkipButton extends StatelessWidget {
  const _SkipButton({
    required this.tooltip,
    required this.icon,
    required this.size,
    required this.enabled,
    required this.onTap,
  });

  final String tooltip;
  final IconData icon;
  final double size;
  final bool enabled;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Tooltip(
      message: tooltip,
      child: NeumorphicInteractiveContainer(
        onTap: onTap,
        margin: const EdgeInsets.symmetric(horizontal: AppDimens.xs),
        padding: const EdgeInsets.all(AppDimens.md),
        decoration: const BoxDecoration(shape: BoxShape.circle),
        child: Icon(
          icon,
          size: size,
          color: enabled ? theme.colorScheme.primary : theme.disabledColor,
        ),
      ),
    );
  }
}

// * Artwork and title of the track that is already playing.
class _NowPlayingCard extends StatelessWidget {
  final Track track;

  const _NowPlayingCard({super.key, required this.track});

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final tokens = theme.extension<AppDesignTokens>();

    return Container(
      margin: const EdgeInsets.symmetric(
        horizontal: AppDimens.lg,
        vertical: AppDimens.xs,
      ),
      width: double.infinity,
      decoration: BoxDecoration(
        color: theme.colorScheme.surface,
        borderRadius:
            tokens?.cardRadius ?? BorderRadius.circular(AppDimens.radiusLarge),
        boxShadow: tokens?.neumorphicShadow,
      ),
      child: ClipRRect(
        borderRadius:
            tokens?.cardRadius ?? BorderRadius.circular(AppDimens.radiusLarge),
        child: Column(
          children: [
            Expanded(child: _NowPlayingArtwork(track: track)),
            Container(
              padding: const EdgeInsets.all(AppDimens.lg),
              width: double.infinity,
              color: theme.colorScheme.surface,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    track.title,
                    style: theme.textTheme.titleLarge?.copyWith(
                      fontWeight: FontWeight.bold,
                    ),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                  const SizedBox(height: AppDimens.xs),
                  Text(
                    track.artist,
                    style: theme.textTheme.bodyLarge?.copyWith(
                      color: theme.disabledColor,
                    ),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _NowPlayingArtwork extends StatelessWidget {
  final Track track;

  const _NowPlayingArtwork({required this.track});

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final artworkUrl = track.artworkUrl;

    Widget fallbackIcon() => Container(
      width: double.infinity,
      height: double.infinity,
      color: theme.colorScheme.primary.withValues(alpha: 0.1),
      child: Icon(Icons.music_note, size: 80, color: theme.disabledColor),
    );

    if (artworkUrl != null && artworkUrl.isNotEmpty) {
      return Image.network(
        artworkUrl,
        width: double.infinity,
        height: double.infinity,
        fit: BoxFit.cover,
        errorBuilder: (ctx, err, stack) => fallbackIcon(),
      );
    }

    return fallbackIcon();
  }
}

class _PlayerTrackCard extends StatelessWidget {
  final Track track;
  final double cardHeight;
  final bool isMobile;

  const _PlayerTrackCard({
    required this.track,
    required this.cardHeight,
    required this.isMobile,
  });

  @override
  Widget build(BuildContext context) {
    return FadeIn(
      duration: const Duration(milliseconds: 600),
      child: SizedBox(
        height: cardHeight,
        width: isMobile ? double.infinity : 400,
        child: _NowPlayingCard(key: ValueKey(track.id), track: track),
      ),
    );
  }
}

class _PlayerBottomSection extends StatelessWidget {
  final PlayerProvider playerProvider;
  final Track track;
  final bool isCompactHeight;
  final VoidCallback onPlayPause;

  const _PlayerBottomSection({
    required this.playerProvider,
    required this.track,
    required this.isCompactHeight,
    required this.onPlayPause,
  });

  @override
  Widget build(BuildContext context) {
    final roomId = playerProvider.voteRoomId;
    final shared = roomId != null;
    final canControl =
        shared &&
        context.watch<EventsProvider>().controlsPlayback(
          context.watch<AuthProvider>().user?.id,
          roomId,
        );
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: AppDimens.xl),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          const PlayerProgressBar(),
          SizedBox(height: isCompactHeight ? AppDimens.md : AppDimens.xl),
          _PlaybackControls(
            isPlaying: playerProvider.isPlaying,
            sharedRoom: shared,
            hasPrevious: !shared,
            hasNext: !shared,
            shuffleEnabled: playerProvider.shuffleEnabled,
            repeatMode: playerProvider.repeatMode,
            onPrevious: playerProvider.skipBackward,
            onPlayPause: !shared || canControl ? onPlayPause : null,
            onNext: playerProvider.playNext,
            onShuffle: playerProvider.toggleShuffle,
            onCycleRepeat: playerProvider.cycleRepeat,
            isCompact: isCompactHeight,
          ),
          SizedBox(height: isCompactHeight ? AppDimens.sm : AppDimens.lg),
        ],
      ),
    );
  }
}
