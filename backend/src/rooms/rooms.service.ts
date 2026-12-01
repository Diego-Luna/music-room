import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { SubscriptionService } from '../subscription/subscription.service';
import { CreateRoomDto, RoomKind, VoteWindow } from './dto/create-room.dto';
import { UpdateRoomDto } from './dto/update-room.dto';

const EDIT_ROLES = new Set(['OWNER', 'ADMIN']);
// VI.3 — "free limited subscription / unlimited paid": FREE accounts are
// capped at N owned rooms; PREMIUM is unlimited.
const FREE_ROOM_LIMIT = 3;

@Injectable()
export class RoomsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly subscription: SubscriptionService,
    @Optional() private readonly realtime?: RealtimeService,
  ) {}

  async create(userId: string, dto: CreateRoomDto) {
    this.validateVoteSettings(dto);
    this.validateLocationSettings(dto);
    await this.requirePlaylistEntitlement(userId, dto.kind);
    await this.requireRoomQuota(userId);

    const room = await this.prisma.$transaction(async (tx) => {
      const room = await tx.room.create({
        data: {
          name: dto.name,
          description: dto.description,
          kind: dto.kind,
          visibility: dto.visibility ?? 'PUBLIC',
          ownerId: userId,
          editAccess: dto.editAccess ?? 'EVERYONE',
          voteAccess: dto.voteAccess ?? 'EVERYONE',
          voteWindow: dto.voteWindow ?? 'ALWAYS',
          voteStartsAt: dto.voteStartsAt ? new Date(dto.voteStartsAt) : null,
          voteEndsAt: dto.voteEndsAt ? new Date(dto.voteEndsAt) : null,
          voteLocationLat: dto.voteLocationLat ?? null,
          voteLocationLng: dto.voteLocationLng ?? null,
          voteLocationRadiusM: dto.voteLocationRadiusM ?? null,
        },
      });
      await tx.roomMember.create({
        data: { roomId: room.id, userId, role: 'OWNER' },
      });
      return { ...room, myRole: 'OWNER' as const, canEdit: true };
    });
    const payload = {
      roomId: room.id,
      kind: room.kind,
      name: room.name,
    };
    // ! V.2.1 / V.2.3 / V.6: never broadcast private room metadata to unrelated clients
    if (room.visibility === 'PUBLIC') {
      this.realtime?.emitToAll('room:created', payload);
    } else {
      this.realtime?.emitToUser(userId, 'room:created', payload);
    }
    return room;
  }

  async findOne(roomId: string, userId: string) {
    const room = await this.prisma.room.findUnique({ where: { id: roomId } });
    if (!room) throw new NotFoundException('Room not found');

    if (room.visibility === 'PRIVATE') {
      const isOwner = room.ownerId === userId;
      const member = isOwner
        ? null
        : await this.prisma.roomMember.findUnique({
            where: { roomId_userId: { roomId, userId } },
          });
      if (!isOwner && !member) {
        throw new NotFoundException('Room not found');
      }
    }
    return { ...room, canEdit: await this.callerCanEdit(room, userId) };
  }

  async list(userId: string) {
    const rooms = await this.prisma.room.findMany({
      where: {
        OR: [
          { visibility: 'PUBLIC' },
          { ownerId: userId },
          { members: { some: { userId } } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      include: {
        members: {
          where: { userId },
          select: { role: true },
          take: 1,
        },
      },
    });
    const invitedRoomIds = await this.invitedRoomIds(
      userId,
      rooms
        .filter(
          (room) =>
            room.editAccess === 'INVITED_ONLY' && room.ownerId !== userId,
        )
        .map((room) => room.id),
    );
    return rooms.map((room) => {
      const { members, ...rest } = room;
      const membership = members?.[0]?.role ?? null;
      return {
        ...rest,
        myRole: membership ?? (room.ownerId === userId ? 'OWNER' : null),
        canEdit: this.canEditRoom(room, userId, invitedRoomIds.has(room.id)),
      };
    });
  }

  async update(roomId: string, userId: string, dto: UpdateRoomDto) {
    const room = await this.requireEditableRoom(roomId, userId);

    this.validateVoteSettings({ ...room, ...dto } as CreateRoomDto);
    this.validateLocationSettings({ ...room, ...dto } as CreateRoomDto);

    const goingPrivate =
      room.visibility === 'PUBLIC' && dto.visibility === 'PRIVATE';

    const updated = await this.prisma.room.update({
      where: { id: roomId },
      data: {
        name: dto.name,
        description: dto.description,
        visibility: dto.visibility,
        editAccess: dto.editAccess,
        voteAccess: dto.voteAccess,
        voteWindow: dto.voteWindow,
        voteStartsAt: dto.voteStartsAt
          ? new Date(dto.voteStartsAt)
          : undefined,
        voteEndsAt: dto.voteEndsAt ? new Date(dto.voteEndsAt) : undefined,
        voteLocationLat: dto.voteLocationLat,
        voteLocationLng: dto.voteLocationLng,
        voteLocationRadiusM: dto.voteLocationRadiusM,
      },
    });

    if (goingPrivate) {
      await this.evictNonInvitedMembers(
        roomId,
        updated.name,
        room.ownerId,
      );
    }
    return updated;
  }

  /**
   * When a room flips PUBLIC → PRIVATE, members who joined freely (without
   * an invitation) lose their place: a private room may only contain
   * invited users (V.2.1/V.2.3 — "only invited users can access"). They
   * are removed and notified; the owner and invited users are kept.
   */
  private async evictNonInvitedMembers(
    roomId: string,
    roomName: string,
    ownerId: string,
  ): Promise<void> {
    const invitations = await this.prisma.roomInvitation.findMany({
      where: { roomId, status: { in: ['PENDING', 'ACCEPTED'] } },
      select: { inviteeId: true },
    });
    const allowed = new Set(invitations.map((i) => i.inviteeId));
    allowed.add(ownerId);

    const members = await this.prisma.roomMember.findMany({
      where: { roomId },
      select: { userId: true },
    });
    const toEvict = members
      .map((m) => m.userId)
      .filter((id) => !allowed.has(id));
    if (toEvict.length === 0) return;

    await this.prisma.roomMember.deleteMany({
      where: { roomId, userId: { in: toEvict } },
    });
    for (const userId of toEvict) {
      await this.realtime?.disconnectUserFromRoom(userId, roomId);
      this.realtime?.emitToUser(userId, 'room:kicked', { roomId, roomName });
    }
  }

  // Same rule as PlaylistService.requireEditor: EVERYONE may edit, and
  // INVITED_ONLY stays with the owner plus a live invitation. Membership
  // alone (a public join) does not grant it.
  private canEditRoom(
    room: { id: string; ownerId: string; editAccess: string },
    userId: string,
    invited: boolean,
  ): boolean {
    if (room.editAccess !== 'INVITED_ONLY') return true;
    if (room.ownerId === userId) return true;
    return invited;
  }

  private async callerCanEdit(
    room: { id: string; ownerId: string; editAccess: string },
    userId: string,
  ): Promise<boolean> {
    if (room.editAccess !== 'INVITED_ONLY' || room.ownerId === userId) {
      return this.canEditRoom(room, userId, false);
    }
    const invited = await this.invitedRoomIds(userId, [room.id]);
    return this.canEditRoom(room, userId, invited.has(room.id));
  }

  private async invitedRoomIds(
    userId: string,
    roomIds: string[],
  ): Promise<Set<string>> {
    if (roomIds.length === 0) return new Set();
    const rows = await this.prisma.roomInvitation.findMany({
      where: {
        inviteeId: userId,
        roomId: { in: roomIds },
        OR: [
          { status: 'ACCEPTED' },
          { status: 'PENDING', expiresAt: { gt: new Date() } },
        ],
      },
      select: { roomId: true },
    });
    return new Set(rows.map((row) => row.roomId));
  }

  async remove(roomId: string, userId: string) {
    const room = await this.prisma.room.findUnique({ where: { id: roomId } });
    if (!room) throw new NotFoundException('Room not found');
    if (room.ownerId !== userId) {
      throw new ForbiddenException('Only the owner can delete this room');
    }
    await this.prisma.room.delete({ where: { id: roomId } });
    const payload = {
      roomId,
      kind: room.kind,
      name: room.name,
    };
    if (room.visibility === 'PUBLIC') {
      this.realtime?.emitToAll('room:deleted', payload);
    } else {
      this.realtime?.emitToRoom(roomId, 'room:deleted', payload);
    }
  }

  private async requireEditableRoom(roomId: string, userId: string) {
    const room = await this.prisma.room.findUnique({ where: { id: roomId } });
    if (!room) throw new NotFoundException('Room not found');

    if (room.ownerId === userId) return room;

    const member = await this.prisma.roomMember.findUnique({
      where: { roomId_userId: { roomId, userId } },
    });

    if (!member) {
      // Don't leak existence of a private room to non-members
      if (room.visibility === 'PRIVATE') {
        throw new NotFoundException('Room not found');
      }
      throw new ForbiddenException('You are not a member of this room');
    }

    if (!EDIT_ROLES.has(member.role)) {
      throw new ForbiddenException('Insufficient role for this action');
    }
    return room;
  }

  // VI.3 — caps the FREE tier at FREE_ROOM_LIMIT owned rooms, PREMIUM is
  // unlimited. Caps ownership only — a FREE user can still JOIN any
  // number of rooms as a member, vote, participate. The mandatory
  // services remain fully accessible at any tier.
  private async requireRoomQuota(userId: string): Promise<void> {
    const { tier } = await this.subscription.getMine(userId);
    if (tier === 'PREMIUM') return;
    const owned = await this.prisma.room.count({
      where: { ownerId: userId },
    });
    if (owned >= FREE_ROOM_LIMIT) {
      throw new ForbiddenException(
        `Free accounts are limited to ${FREE_ROOM_LIMIT} owned rooms — upgrade to PREMIUM for unlimited`,
      );
    }
  }

  // VI.3 — only PREMIUM accounts may create (host) playlist rooms. Free
  // accounts keep VOTE rooms, delegation, and edit any playlist its edit
  // license allows (V.2.3). Downgrading never deletes existing playlists.
  private async requirePlaylistEntitlement(
    userId: string,
    kind: RoomKind,
  ): Promise<void> {
    if (kind === RoomKind.PLAYLIST) {
      await this.subscription.assertPremium(userId);
    }
  }

  private validateVoteSettings(dto: Partial<CreateRoomDto>) {
    if (dto.voteWindow !== VoteWindow.SCHEDULED) return;
    if (!dto.voteStartsAt || !dto.voteEndsAt) {
      throw new BadRequestException(
        'voteStartsAt and voteEndsAt are required for SCHEDULED windows',
      );
    }
    const start = new Date(dto.voteStartsAt).getTime();
    const end = new Date(dto.voteEndsAt).getTime();
    if (!(end > start)) {
      throw new BadRequestException('voteEndsAt must be after voteStartsAt');
    }
  }

  async setPlayback(roomId: string, userId: string, paused: boolean) {
    const room = await this.prisma.room.findUnique({ where: { id: roomId } });
    if (!room) throw new NotFoundException('Room not found');
    if (room.kind !== 'VOTE') {
      throw new BadRequestException('Room is not a VOTE room');
    }
    await this.requirePlaybackControl(room, userId);
    if (!room.currentTrackId || !room.currentTrackStartedAt) {
      throw new BadRequestException('Nothing is playing');
    }

    const now = new Date();
    let startedAt = room.currentTrackStartedAt;
    let pausedAt: Date | null = room.playbackPausedAt;
    if (paused) {
      pausedAt = pausedAt ?? now;
    } else if (pausedAt) {
      const elapsed = pausedAt.getTime() - startedAt.getTime();
      startedAt = new Date(now.getTime() - Math.max(0, elapsed));
      pausedAt = null;
    }

    const updated = await this.prisma.room.update({
      where: { id: roomId },
      data: {
        currentTrackStartedAt: startedAt,
        playbackPausedAt: pausedAt,
      },
    });
    const positionMs = Math.max(
      0,
      (pausedAt ?? now).getTime() - startedAt.getTime(),
    );
    this.realtime?.emitToRoom(roomId, 'playback:state', {
      roomId,
      trackId: room.currentTrackId,
      startedAt: startedAt.toISOString(),
      pausedAt: pausedAt?.toISOString() ?? null,
      positionMs,
    });
    return updated;
  }

  private async requirePlaybackControl(
    room: { id: string; ownerId: string },
    userId: string,
  ) {
    if (room.ownerId === userId) return;
    const member = await this.prisma.roomMember.findUnique({
      where: { roomId_userId: { roomId: room.id, userId } },
    });
    if (member && EDIT_ROLES.has(member.role)) return;
    throw new ForbiddenException(
      'Only the owner or an admin can control playback',
    );
  }

  private validateLocationSettings(dto: Partial<CreateRoomDto>) {
    const fields = [
      dto.voteLocationLat,
      dto.voteLocationLng,
      dto.voteLocationRadiusM,
    ];
    const provided = fields.filter((v) => v !== undefined && v !== null).length;
    if (provided !== 0 && provided !== 3) {
      throw new BadRequestException(
        'voteLocation requires lat, lng and radius together',
      );
    }
  }
}
