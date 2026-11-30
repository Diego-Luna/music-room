import { Injectable, Logger } from '@nestjs/common';
import type { Server } from 'socket.io';

export const roomChannel = (roomId: string) => `room:${roomId}`;
export const userChannel = (userId: string) => `user:${userId}`;

@Injectable()
export class RealtimeService {
  private server: Server | null = null;
  private readonly logger = new Logger(RealtimeService.name);

  setServer(server: Server): void {
    this.server = server;
  }

  emitToRoom(roomId: string, event: string, payload: unknown): void {
    if (!this.server) {
      this.logger.warn(`emit ${event} dropped — gateway not ready`);
      return;
    }
    this.server.to(roomChannel(roomId)).emit(event, payload);
  }

  emitToUser(userId: string, event: string, payload: unknown): void {
    if (!this.server) {
      this.logger.warn(`emit ${event} dropped — gateway not ready`);
      return;
    }
    this.server.to(userChannel(userId)).emit(event, payload);
  }

  // Every connected client. Used when a room appears or disappears, because
  // listeners are not joined to that room's channel yet.
  emitToAll(event: string, payload: unknown): void {
    if (!this.server) {
      this.logger.warn(`emit ${event} dropped — gateway not ready`);
      return;
    }
    this.server.emit(event, payload);
  }

  // Drop a user from a room channel on every socket they hold. A kick or a
  // room flipped to private must stop the live feed immediately: emitting
  // room:kicked is not enough, the socket would stay joined and keep
  // receiving votes and playlist edits.
  async disconnectUserFromRoom(userId: string, roomId: string): Promise<void> {
    if (!this.server) {
      this.logger.warn('disconnectUserFromRoom dropped — gateway not ready');
      return;
    }
    await this.server
      .in(userChannel(userId))
      .socketsLeave(roomChannel(roomId));
  }
}
