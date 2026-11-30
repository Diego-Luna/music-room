import { ApiProperty } from '@nestjs/swagger';

export class RoomDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true }) description!: string | null;
  @ApiProperty({ example: 'VOTE', description: 'VOTE | PLAYLIST' })
  kind!: string;
  @ApiProperty({ example: 'PUBLIC', description: 'PUBLIC | PRIVATE' })
  visibility!: string;
  @ApiProperty() ownerId!: string;
  @ApiProperty({
    nullable: true,
    example: 'MEMBER',
    description:
      "Caller's role in this room: OWNER, ADMIN, MEMBER, or null when they only see it because it is public",
  })
  myRole!: string | null;
  @ApiProperty({
    description:
      'True when this caller may edit the playlist. EVERYONE, or INVITED_ONLY and the caller is the owner or holds a live invitation. Membership alone is not enough.',
  })
  canEdit!: boolean;
  @ApiProperty({ example: 'EVERYONE', description: 'EVERYONE | INVITED_ONLY' })
  editAccess!: string;
  @ApiProperty({ example: 'EVERYONE', description: 'EVERYONE | INVITED_ONLY' })
  voteAccess!: string;
  @ApiProperty({ example: 'ALWAYS', description: 'ALWAYS | SCHEDULED' })
  voteWindow!: string;
  @ApiProperty({ nullable: true }) voteStartsAt!: Date | null;
  @ApiProperty({ nullable: true }) voteEndsAt!: Date | null;
  @ApiProperty({ nullable: true }) voteLocationLat!: number | null;
  @ApiProperty({ nullable: true }) voteLocationLng!: number | null;
  @ApiProperty({ nullable: true }) voteLocationRadiusM!: number | null;
  @ApiProperty({ nullable: true }) currentTrackId!: string | null;
  @ApiProperty({ nullable: true }) currentTrackStartedAt!: Date | null;
  @ApiProperty({
    nullable: true,
    description: 'Set while the room playback is paused by an owner or admin',
  })
  playbackPausedAt!: Date | null;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;
}

export class RoomMemberDto {
  @ApiProperty() id!: string;
  @ApiProperty() roomId!: string;
  @ApiProperty() userId!: string;
  @ApiProperty({ example: 'MEMBER', description: 'OWNER | ADMIN | MEMBER' })
  role!: string;
  @ApiProperty() joinedAt!: Date;
}
