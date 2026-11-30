import 'package:flutter_test/flutter_test.dart';
import 'package:music_room_app/models/room.dart';

void main() {
  test('Room.fromJson maps basic fields correctly', () {
    final json = {
      'id': 'room-1',
      'name': 'My Room',
      'ownerId': 'owner-123',
      'kind': 'PLAYLIST',
      'visibility': 'PUBLIC',
      'tracks': [],
      'createdAt': '2026-05-23T12:00:00.000Z',
    };
    final room = Room.fromJson(json);
    expect(room.id, equals('room-1'));
    expect(room.name, equals('My Room'));
    expect(room.ownerId, equals('owner-123'));
    expect(room.kind, equals(RoomKind.playlist));
  });

  test('INVITED_ONLY edit follows canEdit, not the member role', () {
    Room room({String? myRole, bool? canEdit}) => Room(
      id: 'room-1',
      name: 'Playlist',
      ownerId: 'owner',
      myRole: myRole,
      kind: RoomKind.playlist,
      editAccess: 'INVITED_ONLY',
      canEdit: canEdit,
    );

    expect(
      room(myRole: 'MEMBER', canEdit: false).editableBy('member'),
      isFalse,
    );
    expect(room(canEdit: true).editableBy('invitee'), isTrue);
    expect(room(myRole: 'MEMBER').editableBy('member'), isFalse);
    expect(room().editableBy('owner'), isTrue);
  });

  test('EVERYONE can edit without canEdit', () {
    final room = Room(
      id: 'room-1',
      name: 'Playlist',
      ownerId: 'owner',
      kind: RoomKind.playlist,
      editAccess: 'EVERYONE',
    );
    expect(room.editableBy('stranger'), isTrue);
  });
}
