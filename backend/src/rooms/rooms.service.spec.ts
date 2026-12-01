import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { RoomsService } from './rooms.service';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { SubscriptionService } from '../subscription/subscription.service';
import {
  RoomKind,
  RoomVisibility,
  VoteWindow,
} from './dto/create-room.dto';

describe('RoomsService', () => {
  let service: RoomsService;
  let prisma: Record<string, Record<string, ReturnType<typeof vi.fn>>>;
  let realtime: {
    emitToUser: ReturnType<typeof vi.fn>;
    emitToRoom: ReturnType<typeof vi.fn>;
    disconnectUserFromRoom: ReturnType<typeof vi.fn>;
    emitToAll: ReturnType<typeof vi.fn>;
  };
  let subscription: {
    assertPremium: ReturnType<typeof vi.fn>;
    getMine: ReturnType<typeof vi.fn>;
  };

  const roomRow = {
    id: 'room-1',
    name: 'Chill',
    description: null,
    kind: 'VOTE',
    visibility: 'PUBLIC',
    ownerId: 'user-1',
    editAccess: 'EVERYONE',
    voteAccess: 'EVERYONE',
    voteWindow: 'ALWAYS',
    voteStartsAt: null,
    voteEndsAt: null,
    voteLocationLat: null,
    voteLocationLng: null,
    voteLocationRadiusM: null,
    createdAt: new Date('2026-04-18'),
    updatedAt: new Date('2026-04-18'),
  };

  beforeEach(async () => {
    prisma = {
      room: {
        create: vi.fn().mockResolvedValue(roomRow),
        findUnique: vi.fn(),
        findMany: vi.fn(),
        update: vi.fn().mockResolvedValue(roomRow),
        delete: vi.fn(),
        count: vi.fn().mockResolvedValue(0),
      },
      roomMember: {
        create: vi.fn(),
        findUnique: vi.fn(),
        findMany: vi.fn().mockResolvedValue([]),
        delete: vi.fn(),
        deleteMany: vi.fn(),
        update: vi.fn(),
      },
      roomInvitation: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      $transaction: vi.fn((fn: (tx: unknown) => unknown) => fn(prisma)),
    };
    realtime = {
      emitToUser: vi.fn(),
      emitToRoom: vi.fn(),
      disconnectUserFromRoom: vi.fn().mockResolvedValue(undefined),
      emitToAll: vi.fn(),
    };
    subscription = {
      assertPremium: vi.fn(),
      getMine: vi.fn().mockResolvedValue({ tier: 'PREMIUM' }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RoomsService,
        { provide: PrismaService, useValue: prisma },
        { provide: RealtimeService, useValue: realtime },
        { provide: SubscriptionService, useValue: subscription },
      ],
    }).compile();

    service = module.get<RoomsService>(RoomsService);
  });

  describe('create', () => {
    it('creates a room and adds the owner as OWNER member in one transaction', async () => {
      const room = await service.create('user-1', {
        name: 'Chill',
        kind: RoomKind.VOTE,
      });

      expect(prisma.$transaction).toHaveBeenCalled();
      expect(prisma.room.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          name: 'Chill',
          kind: 'VOTE',
          ownerId: 'user-1',
          visibility: 'PUBLIC',
        }),
      });
      expect(prisma.roomMember.create).toHaveBeenCalledWith({
        data: { roomId: 'room-1', userId: 'user-1', role: 'OWNER' },
      });
      expect(room.id).toBe('room-1');
      expect(realtime.emitToAll).toHaveBeenCalledWith('room:created', {
        roomId: 'room-1',
        kind: 'VOTE',
        name: 'Chill',
      });
    });

    it('emits room:created only to the owner when visibility is PRIVATE', async () => {
      prisma.room.create.mockResolvedValue({
        ...roomRow,
        visibility: 'PRIVATE',
      });
      prisma.roomMember.create.mockResolvedValue({ id: 'm1' });

      await service.create('user-1', {
        name: 'Chill',
        kind: 'VOTE',
        visibility: 'PRIVATE',
      });

      expect(realtime.emitToAll).not.toHaveBeenCalled();
      expect(realtime.emitToUser).toHaveBeenCalledWith(
        'user-1',
        'room:created',
        {
          roomId: 'room-1',
          kind: 'VOTE',
          name: 'Chill',
        },
      );
    });

    it('rejects a SCHEDULED vote window missing start/end', async () => {
      await expect(
        service.create('user-1', {
          name: 'Bad',
          kind: RoomKind.VOTE,
          voteWindow: VoteWindow.SCHEDULED,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects a SCHEDULED window where end <= start', async () => {
      await expect(
        service.create('user-1', {
          name: 'Bad',
          kind: RoomKind.VOTE,
          voteWindow: VoteWindow.SCHEDULED,
          voteStartsAt: '2026-04-18T12:00:00Z',
          voteEndsAt: '2026-04-18T11:00:00Z',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects a location with missing longitude or radius', async () => {
      await expect(
        service.create('user-1', {
          name: 'Bad',
          kind: RoomKind.VOTE,
          voteLocationLat: 48.85,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('lets a PREMIUM user create a PLAYLIST room (VI.3)', async () => {
      subscription.assertPremium.mockResolvedValue(undefined);
      await expect(
        service.create('user-1', { name: 'PL', kind: RoomKind.PLAYLIST }),
      ).resolves.toBeDefined();
    });

    it('rejects a FREE user creating a PLAYLIST room (VI.3 premium gate)', async () => {
      subscription.assertPremium.mockRejectedValue(new ForbiddenException());
      await expect(
        service.create('user-1', { name: 'PL', kind: RoomKind.PLAYLIST }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('does not gate VOTE room creation by the playlist-only premium check', async () => {
      subscription.assertPremium.mockRejectedValue(new ForbiddenException());
      await expect(
        service.create('user-1', { name: 'V', kind: RoomKind.VOTE }),
      ).resolves.toBeDefined();
      expect(subscription.assertPremium).not.toHaveBeenCalled();
    });

    it('rejects a FREE user creating beyond the room quota (VI.3)', async () => {
      subscription.getMine.mockResolvedValue({ tier: 'FREE' });
      prisma.room.count.mockResolvedValue(3); // at the cap
      await expect(
        service.create('user-1', { name: 'X', kind: RoomKind.VOTE }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('lets a FREE user create when below the room quota', async () => {
      subscription.getMine.mockResolvedValue({ tier: 'FREE' });
      prisma.room.count.mockResolvedValue(2); // under the cap
      await expect(
        service.create('user-1', { name: 'X', kind: RoomKind.VOTE }),
      ).resolves.toBeDefined();
    });

    it('does not apply the room quota to PREMIUM users', async () => {
      subscription.getMine.mockResolvedValue({ tier: 'PREMIUM' });
      prisma.room.count.mockResolvedValue(100); // way over the FREE cap
      await expect(
        service.create('user-1', { name: 'X', kind: RoomKind.VOTE }),
      ).resolves.toBeDefined();
      expect(prisma.room.count).not.toHaveBeenCalled();
    });
  });

  describe('findOne', () => {
    it('returns a public room to anyone', async () => {
      prisma.room.findUnique.mockResolvedValue({
        ...roomRow,
        visibility: 'PUBLIC',
      });
      prisma.roomMember.findUnique.mockResolvedValue(null);
      const room = await service.findOne('room-1', 'another-user');
      expect(room.id).toBe('room-1');
    });

    it('returns a private room to a member', async () => {
      prisma.room.findUnique.mockResolvedValue({
        ...roomRow,
        visibility: 'PRIVATE',
      });
      prisma.roomMember.findUnique.mockResolvedValue({
        roomId: 'room-1',
        userId: 'user-2',
        role: 'MEMBER',
      });
      const room = await service.findOne('room-1', 'user-2');
      expect(room.id).toBe('room-1');
    });

    it('hides a private room from non-members (404)', async () => {
      prisma.room.findUnique.mockResolvedValue({
        ...roomRow,
        visibility: 'PRIVATE',
      });
      prisma.roomMember.findUnique.mockResolvedValue(null);
      await expect(
        service.findOne('room-1', 'another-user'),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws 404 for a missing room', async () => {
      prisma.room.findUnique.mockResolvedValue(null);
      await expect(service.findOne('missing', 'user-1')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('list', () => {
    it('returns the public rooms + rooms the user owns + rooms the user is a member of', async () => {
      prisma.room.findMany.mockResolvedValue([
        { ...roomRow, members: [{ role: 'OWNER' }] },
        {
          ...roomRow,
          id: 'room-2',
          ownerId: 'user-2',
          members: [{ role: 'MEMBER' }],
        },
        {
          ...roomRow,
          id: 'room-3',
          ownerId: 'user-3',
          members: [],
        },
      ]);
      const rooms = await service.list('user-1');

      const call = prisma.room.findMany.mock.calls[0][0] as {
        where: { OR: unknown[] };
        include: { members: { where: { userId: string } } };
      };
      expect(call.where.OR).toEqual(
        expect.arrayContaining([
          { visibility: 'PUBLIC' },
          { ownerId: 'user-1' },
          { members: { some: { userId: 'user-1' } } },
        ]),
      );
      expect(call.include.members.where.userId).toBe('user-1');
      expect(rooms.map((room) => room.myRole)).toEqual([
        'OWNER',
        'MEMBER',
        null,
      ]);
      expect(rooms[0]).not.toHaveProperty('members');
    });

    it('canEdit follows the invitation, not the member role', async () => {
      prisma.room.findMany.mockResolvedValue([
        {
          ...roomRow,
          id: 'open',
          kind: 'PLAYLIST',
          editAccess: 'EVERYONE',
          ownerId: 'user-2',
          members: [{ role: 'MEMBER' }],
        },
        {
          ...roomRow,
          id: 'closed-member',
          kind: 'PLAYLIST',
          editAccess: 'INVITED_ONLY',
          ownerId: 'user-2',
          members: [{ role: 'MEMBER' }],
        },
        {
          ...roomRow,
          id: 'closed-invited',
          kind: 'PLAYLIST',
          editAccess: 'INVITED_ONLY',
          ownerId: 'user-2',
          members: [],
        },
      ]);
      prisma.roomInvitation.findMany.mockResolvedValue([
        { roomId: 'closed-invited' },
      ]);

      const rooms = await service.list('user-1');

      expect(rooms.map((room) => room.canEdit)).toEqual([true, false, true]);
    });
  });

  describe('update', () => {
    it('lets the owner update name and visibility', async () => {
      prisma.room.findUnique.mockResolvedValue(roomRow);
      prisma.roomMember.findUnique.mockResolvedValue(null);

      await service.update('room-1', 'user-1', {
        name: 'New',
        visibility: RoomVisibility.PRIVATE,
      });

      expect(prisma.room.update).toHaveBeenCalledWith({
        where: { id: 'room-1' },
        data: expect.objectContaining({
          name: 'New',
          visibility: 'PRIVATE',
        }),
      });
    });

    it('lets an ADMIN member update the room', async () => {
      prisma.room.findUnique.mockResolvedValue(roomRow);
      prisma.roomMember.findUnique.mockResolvedValue({
        userId: 'admin-1',
        role: 'ADMIN',
      });

      await expect(
        service.update('room-1', 'admin-1', { name: 'X' }),
      ).resolves.not.toThrow();
    });

    it('rejects a regular MEMBER', async () => {
      prisma.room.findUnique.mockResolvedValue(roomRow);
      prisma.roomMember.findUnique.mockResolvedValue({
        userId: 'member-1',
        role: 'MEMBER',
      });
      await expect(
        service.update('room-1', 'member-1', { name: 'X' }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('rejects a stranger with 404 (never leaks existence of a private room)', async () => {
      prisma.room.findUnique.mockResolvedValue({
        ...roomRow,
        visibility: 'PRIVATE',
      });
      prisma.roomMember.findUnique.mockResolvedValue(null);
      await expect(
        service.update('room-1', 'stranger', { name: 'X' }),
      ).rejects.toThrow(NotFoundException);
    });

    it('evicts non-invited members when the room goes PUBLIC → PRIVATE', async () => {
      prisma.room.findUnique.mockResolvedValue(roomRow); // PUBLIC, owner user-1
      prisma.room.update.mockResolvedValue({
        ...roomRow,
        visibility: 'PRIVATE',
      });
      prisma.roomInvitation.findMany.mockResolvedValue([
        { inviteeId: 'invited-1' },
      ]);
      prisma.roomMember.findMany.mockResolvedValue([
        { userId: 'user-1' }, // owner
        { userId: 'invited-1' }, // invited
        { userId: 'freerider-1' }, // joined freely
        { userId: 'freerider-2' },
      ]);

      await service.update('room-1', 'user-1', {
        visibility: RoomVisibility.PRIVATE,
      });

      expect(prisma.roomMember.deleteMany).toHaveBeenCalledWith({
        where: {
          roomId: 'room-1',
          userId: { in: ['freerider-1', 'freerider-2'] },
        },
      });
      expect(realtime.emitToUser).toHaveBeenCalledWith(
        'freerider-1',
        'room:kicked',
        expect.objectContaining({ roomId: 'room-1' }),
      );
      expect(realtime.emitToUser).toHaveBeenCalledWith(
        'freerider-2',
        'room:kicked',
        expect.objectContaining({ roomId: 'room-1' }),
      );
      expect(realtime.disconnectUserFromRoom).toHaveBeenCalledWith(
        'freerider-1',
        'room-1',
      );
      expect(realtime.disconnectUserFromRoom).toHaveBeenCalledWith(
        'freerider-2',
        'room-1',
      );
    });

    it('keeps the owner and invited members when going PUBLIC → PRIVATE', async () => {
      prisma.room.findUnique.mockResolvedValue(roomRow);
      prisma.room.update.mockResolvedValue({
        ...roomRow,
        visibility: 'PRIVATE',
      });
      prisma.roomInvitation.findMany.mockResolvedValue([
        { inviteeId: 'invited-1' },
      ]);
      prisma.roomMember.findMany.mockResolvedValue([
        { userId: 'user-1' },
        { userId: 'invited-1' },
      ]);

      await service.update('room-1', 'user-1', {
        visibility: RoomVisibility.PRIVATE,
      });

      expect(prisma.roomMember.deleteMany).not.toHaveBeenCalled();
    });

    it('does not evict anyone when visibility is unchanged', async () => {
      prisma.room.findUnique.mockResolvedValue(roomRow);
      await service.update('room-1', 'user-1', { name: 'Renamed' });
      expect(prisma.roomMember.deleteMany).not.toHaveBeenCalled();
    });

    it('does not evict when the room goes PRIVATE → PUBLIC', async () => {
      prisma.room.findUnique.mockResolvedValue({
        ...roomRow,
        visibility: 'PRIVATE',
      });
      await service.update('room-1', 'user-1', {
        visibility: RoomVisibility.PUBLIC,
      });
      expect(prisma.roomMember.deleteMany).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('lets the owner delete the room', async () => {
      prisma.room.findUnique.mockResolvedValue(roomRow);
      await service.remove('room-1', 'user-1');
      expect(prisma.room.delete).toHaveBeenCalledWith({
        where: { id: 'room-1' },
      });
      expect(realtime.emitToAll).toHaveBeenCalledWith('room:deleted', {
        roomId: 'room-1',
        kind: 'VOTE',
        name: 'Chill',
      });
    });

    it('emits room:deleted only to the room channel when visibility is PRIVATE', async () => {
      prisma.room.findUnique.mockResolvedValue({
        ...roomRow,
        visibility: 'PRIVATE',
      });
      await service.remove('room-1', 'user-1');

      expect(realtime.emitToAll).not.toHaveBeenCalled();
      expect(realtime.emitToRoom).toHaveBeenCalledWith(
        'room-1',
        'room:deleted',
        {
          roomId: 'room-1',
          kind: 'VOTE',
          name: 'Chill',
        },
      );
    });

    it('rejects an ADMIN (only the owner can delete)', async () => {
      prisma.room.findUnique.mockResolvedValue(roomRow);
      prisma.roomMember.findUnique.mockResolvedValue({
        userId: 'admin-1',
        role: 'ADMIN',
      });
      await expect(
        service.remove('room-1', 'admin-1'),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('setPlayback', () => {
    const playing = {
      ...roomRow,
      currentTrackId: 'track-1',
      currentTrackStartedAt: new Date(Date.now() - 20_000),
      playbackPausedAt: null,
    };

    it('lets the owner pause and tells the room', async () => {
      prisma.room.findUnique.mockResolvedValue(playing);
      prisma.room.update.mockResolvedValue({
        ...playing,
        playbackPausedAt: new Date(),
      });

      await service.setPlayback('room-1', 'user-1', true);

      expect(prisma.room.update).toHaveBeenCalledWith({
        where: { id: 'room-1' },
        data: {
          currentTrackStartedAt: playing.currentTrackStartedAt,
          playbackPausedAt: expect.any(Date),
        },
      });
      expect(realtime.emitToRoom).toHaveBeenCalledWith(
        'room-1',
        'playback:state',
        expect.objectContaining({
          roomId: 'room-1',
          trackId: 'track-1',
          pausedAt: expect.any(String),
        }),
      );
    });

    it('rejects a member who is not an admin', async () => {
      prisma.room.findUnique.mockResolvedValue(playing);
      prisma.roomMember.findUnique.mockResolvedValue({ role: 'MEMBER' });

      await expect(
        service.setPlayback('room-1', 'member-1', true),
      ).rejects.toThrow(ForbiddenException);
      expect(prisma.room.update).not.toHaveBeenCalled();
    });
  });
});
