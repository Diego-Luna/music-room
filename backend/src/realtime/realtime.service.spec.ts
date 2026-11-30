import { Test } from '@nestjs/testing';
import { RealtimeService, roomChannel, userChannel } from './realtime.service';

describe('RealtimeService', () => {
  let service: RealtimeService;
  let emit: ReturnType<typeof vi.fn>;
  let to: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [RealtimeService],
    }).compile();
    service = module.get(RealtimeService);

    emit = vi.fn();
    to = vi.fn(() => ({ emit }));
    service.setServer({ to } as never);
  });

  it('emits to the room channel', () => {
    service.emitToRoom('room-1', 'member:joined', { userId: 'u1' });
    expect(to).toHaveBeenCalledWith(roomChannel('room-1'));
    expect(emit).toHaveBeenCalledWith('member:joined', { userId: 'u1' });
  });

  it('emits to the user channel', () => {
    service.emitToUser('u1', 'invitation:new', { roomId: 'r1' });
    expect(to).toHaveBeenCalledWith(userChannel('u1'));
    expect(emit).toHaveBeenCalledWith('invitation:new', { roomId: 'r1' });
  });

  it('drops the emit and logs a warning when the server is not ready', async () => {
    const fresh = new RealtimeService();
    expect(() => fresh.emitToRoom('r', 'e', {})).not.toThrow();
    expect(() => fresh.emitToUser('u', 'e', {})).not.toThrow();
    await expect(fresh.disconnectUserFromRoom('u', 'r')).resolves.toBeUndefined();
  });

  it('broadcasts to every connected client', () => {
    const broadcast = vi.fn();
    service.setServer({ to, emit: broadcast } as never);
    service.emitToAll('room:created', { roomId: 'room-1' });
    expect(broadcast).toHaveBeenCalledWith('room:created', { roomId: 'room-1' });
  });

  it('removes the user sockets from the room channel', async () => {
    const socketsLeave = vi.fn().mockResolvedValue(undefined);
    const inRoom = vi.fn(() => ({ socketsLeave }));
    service.setServer({ to, in: inRoom } as never);

    await service.disconnectUserFromRoom('u1', 'room-1');

    expect(inRoom).toHaveBeenCalledWith(userChannel('u1'));
    expect(socketsLeave).toHaveBeenCalledWith(roomChannel('room-1'));
  });
});
