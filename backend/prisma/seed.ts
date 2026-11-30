import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import * as bcrypt from 'bcrypt';

const prisma = new PrismaClient({
	adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

interface SeedTrackMeta {
	provider: 'deezer';
	providerId: string;
	title: string;
	artist: string;
	durationMs: number;
	artworkUrl: string | null;
	previewUrl: string | null;
}

interface DeezerTrackItem {
	id?: number;
	title?: string;
	duration?: number;
	preview?: string;
	artist?: { name?: string };
	album?: { cover_medium?: string; cover?: string };
}

// * Fetch real Deezer track metadata (fresh previewUrl + artworkUrl) with offline fallback
async function fetchDeezerTrack(
	query: string,
	fallback: SeedTrackMeta,
): Promise<SeedTrackMeta> {
	try {
		const url = `https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=5`;
		const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
		if (!res.ok) return fallback;
		const json = (await res.json()) as { data?: DeezerTrackItem[] };
		const hit = (json.data ?? []).find((t) => Boolean(t.id && t.preview));
		if (!hit?.id) return fallback;
		return {
			provider: 'deezer',
			providerId: String(hit.id),
			title: hit.title ?? fallback.title,
			artist: hit.artist?.name ?? fallback.artist,
			durationMs: (hit.duration ?? 30) * 1000,
			artworkUrl: hit.album?.cover_medium ?? hit.album?.cover ?? null,
			previewUrl: hit.preview ?? null,
		};
	} catch (err) {
		console.warn(`[seed] Deezer lookup failed for "${query}", using fallback:`, err);
		return fallback;
	}
}

// * Clear existing data in FK-safe order to avoid conflicts on re-run
async function clearData() {
	await prisma.musicControlDelegation.deleteMany();
	await prisma.roomInvitation.deleteMany();
	await prisma.friendship.deleteMany();
	await prisma.trackVote.deleteMany();
	await prisma.track.deleteMany();
	await prisma.roomMember.deleteMany();
	await prisma.room.deleteMany();
	await prisma.deviceToken.deleteMany();
	await prisma.refreshToken.deleteMany();
	await prisma.emailVerification.deleteMany();
	await prisma.passwordReset.deleteMany();
	await prisma.socialAccount.deleteMany();
	await prisma.user.deleteMany();
}

// * Create 3 evaluation users: Demo (PREMIUM), Alice (PREMIUM, friend), Bob (FREE, non-friend)
async function seedUsers(passwordHash: string) {
	const demoUser = await prisma.user.create({
		data: {
			email: 'demo@musicroom.local',
			passwordHash,
			displayName: 'Demo User',
			emailVerified: true,
			subscriptionTier: 'PREMIUM',
			visibility: 'PUBLIC',
			musicPreferences: ['House', 'Techno', 'Disco'],
			publicInfo: 'DJ and host of Music Room demo sessions.',
			friendsInfo: 'Available for device control delegation.',
			privateInfo: 'Demo private notes (owner only).',
		},
	});

	const friend1 = await prisma.user.create({
		data: {
			email: 'friend1@musicroom.local',
			passwordHash,
			displayName: 'Alice Smith',
			emailVerified: true,
			subscriptionTier: 'PREMIUM',
			visibility: 'PUBLIC',
			musicPreferences: ['Indie', 'Synthpop'],
			publicInfo: 'Collaborative playlist curator.',
			friendsInfo: 'Friend of Demo User.',
		},
	});

	const friend2 = await prisma.user.create({
		data: {
			email: 'friend2@musicroom.local',
			passwordHash,
			displayName: 'Bob Jones',
			emailVerified: true,
			subscriptionTier: 'FREE',
			visibility: 'PUBLIC',
			musicPreferences: ['Rock', 'Jazz'],
			publicInfo: 'Free-tier listener for VI.3 & outsider checks.',
		},
	});

	await prisma.friendship.create({
		data: {
			requesterId: demoUser.id,
			addresseeId: friend1.id,
			status: 'ACCEPTED',
			respondedAt: new Date(),
		},
	});

	return { demoUser, friend1, friend2 };
}

async function seedChillVoteRoom(
	ownerId: string,
	f1Id: string,
	f2Id: string,
	tracks: SeedTrackMeta[],
) {
	const room = await prisma.room.create({
		data: {
			name: 'Chill House Lounge',
			description: 'Vote for your favorite electronic music tracks!',
			kind: 'VOTE',
			visibility: 'PUBLIC',
			voteAccess: 'EVERYONE',
			ownerId,
		},
	});

	await prisma.roomMember.createMany({
		data: [
			{ roomId: room.id, userId: ownerId, role: 'OWNER' },
			{ roomId: room.id, userId: f1Id, role: 'MEMBER' },
		],
	});

	const [t1, t2] = await Promise.all([
		prisma.track.create({ data: { roomId: room.id, ...tracks[0], addedById: ownerId, score: 2 } }),
		prisma.track.create({ data: { roomId: room.id, ...tracks[1], addedById: f1Id, score: 1 } }),
	]);
	await prisma.track.create({ data: { roomId: room.id, ...tracks[2], addedById: f2Id, score: 0 } });

	// ! Respect one-vote-per-user-per-room invariant (TracksService.vote)
	await prisma.trackVote.createMany({
		data: [
			{ roomId: room.id, trackId: t1.id, userId: ownerId, value: 1 },
			{ roomId: room.id, trackId: t1.id, userId: f1Id, value: 1 },
			{ roomId: room.id, trackId: t2.id, userId: f2Id, value: 1 },
		],
	});
}

async function seedParisVoteRoom(ownerId: string, tracks: SeedTrackMeta[]) {
	const room = await prisma.room.create({
		data: {
			name: 'Paris Rooftop Party',
			description: 'Deep house & disco — Paris 500m geo-fence.',
			kind: 'VOTE',
			visibility: 'PUBLIC',
			voteAccess: 'EVERYONE',
			voteLocationLat: 48.8566,
			voteLocationLng: 2.3522,
			voteLocationRadiusM: 500,
			ownerId,
		},
	});

	await prisma.roomMember.create({ data: { roomId: room.id, userId: ownerId, role: 'OWNER' } });
	await prisma.track.createMany({
		data: [
			{ roomId: room.id, ...tracks[3], addedById: ownerId },
			{ roomId: room.id, ...tracks[4], addedById: ownerId },
		],
	});
}

async function seedPrivateVoteRoom(ownerId: string, f1Id: string, tracks: SeedTrackMeta[]) {
	const room = await prisma.room.create({
		data: {
			name: 'VIP Backstage Vote',
			description: 'Private event — invited friends only.',
			kind: 'VOTE',
			visibility: 'PRIVATE',
			voteAccess: 'INVITED_ONLY',
			ownerId,
		},
	});

	await prisma.roomMember.createMany({
		data: [
			{ roomId: room.id, userId: ownerId, role: 'OWNER' },
			{ roomId: room.id, userId: f1Id, role: 'MEMBER' },
		],
	});

	await prisma.roomInvitation.create({
		data: {
			roomId: room.id,
			inviterId: ownerId,
			inviteeId: f1Id,
			status: 'ACCEPTED',
			expiresAt: new Date(Date.now() + 7 * 86400000),
			respondedAt: new Date(),
		},
	});

	await prisma.track.create({ data: { roomId: room.id, ...tracks[5], addedById: ownerId } });
}

async function seedPublicPlaylist(ownerId: string, f1Id: string, tracks: SeedTrackMeta[]) {
	const room = await prisma.room.create({
		data: {
			name: 'Summer Vibes 2026',
			description: 'Collaborative summer playlist.',
			kind: 'PLAYLIST',
			visibility: 'PUBLIC',
			editAccess: 'EVERYONE',
			ownerId,
		},
	});

	await prisma.roomMember.createMany({
		data: [
			{ roomId: room.id, userId: ownerId, role: 'OWNER' },
			{ roomId: room.id, userId: f1Id, role: 'MEMBER' },
		],
	});

	await prisma.track.createMany({
		data: [
			{ roomId: room.id, ...tracks[1], addedById: ownerId, position: 'a0' },
			{ roomId: room.id, ...tracks[5], addedById: f1Id, position: 'a1' },
			{ roomId: room.id, ...tracks[2], addedById: ownerId, position: 'a2' },
		],
	});
}

async function seedCuratedPlaylist(ownerId: string, f1Id: string, tracks: SeedTrackMeta[]) {
	const room = await prisma.room.create({
		data: {
			name: 'Curated Radio Lab',
			description: 'Invited editors only.',
			kind: 'PLAYLIST',
			visibility: 'PUBLIC',
			editAccess: 'INVITED_ONLY',
			ownerId,
		},
	});

	await prisma.roomMember.createMany({
		data: [
			{ roomId: room.id, userId: ownerId, role: 'OWNER' },
			{ roomId: room.id, userId: f1Id, role: 'MEMBER' },
		],
	});

	await prisma.roomInvitation.create({
		data: {
			roomId: room.id,
			inviterId: ownerId,
			inviteeId: f1Id,
			status: 'ACCEPTED',
			expiresAt: new Date(Date.now() + 7 * 86400000),
			respondedAt: new Date(),
		},
	});

	await prisma.track.createMany({
		data: [
			{ roomId: room.id, ...tracks[3], addedById: ownerId, position: 'a0' },
			{ roomId: room.id, ...tracks[4], addedById: f1Id, position: 'a1' },
		],
	});
}

async function loadSeedTracks(): Promise<SeedTrackMeta[]> {
	const specs: Array<[string, SeedTrackMeta]> = [
		['daft punk harder better faster stronger', { provider: 'deezer', providerId: '3135556', title: 'Harder, Better, Faster, Stronger', artist: 'Daft Punk', durationMs: 224000, artworkUrl: null, previewUrl: null }],
		['daft punk one more time', { provider: 'deezer', providerId: '3135553', title: 'One More Time', artist: 'Daft Punk', durationMs: 320000, artworkUrl: null, previewUrl: null }],
		['daft punk get lucky', { provider: 'deezer', providerId: '67238735', title: 'Get Lucky', artist: 'Daft Punk', durationMs: 248000, artworkUrl: null, previewUrl: null }],
		['daft punk around the world', { provider: 'deezer', providerId: '3135554', title: 'Around the World', artist: 'Daft Punk', durationMs: 429000, artworkUrl: null, previewUrl: null }],
		['justice d.a.n.c.e.', { provider: 'deezer', providerId: '1109731', title: 'D.A.N.C.E.', artist: 'Justice', durationMs: 242000, artworkUrl: null, previewUrl: null }],
		['daft punk instant crush', { provider: 'deezer', providerId: '67238736', title: 'Instant Crush', artist: 'Daft Punk', durationMs: 337000, artworkUrl: null, previewUrl: null }],
	];
	return Promise.all(specs.map(([q, fb]) => fetchDeezerTrack(q, fb)));
}

async function main() {
	if (process.env.NODE_ENV === 'production') {
		console.log('[seed] NODE_ENV=production → skipping seed');
		return;
	}

	console.log('[seed] starting database seed...');
	await clearData();

	const [passwordHash, tracks] = await Promise.all([
		bcrypt.hash('password123', 12),
		loadSeedTracks(),
	]);
	const { demoUser, friend1, friend2 } = await seedUsers(passwordHash);

	await seedChillVoteRoom(demoUser.id, friend1.id, friend2.id, tracks);
	await seedParisVoteRoom(demoUser.id, tracks);
	await seedPrivateVoteRoom(demoUser.id, friend1.id, tracks);
	await seedPublicPlaylist(demoUser.id, friend1.id, tracks);
	await seedCuratedPlaylist(demoUser.id, friend1.id, tracks);

	const playable = tracks.filter((t) => Boolean(t.previewUrl)).length;
	console.log(`[seed] OK — 3 users (password: password123), ${playable}/${tracks.length} playable Deezer previews:`);
	console.log('  - demo@musicroom.local    (PREMIUM, Owner, friend of Alice)');
	console.log('  - friend1@musicroom.local (PREMIUM, Alice Smith, friend of Demo)');
	console.log('  - friend2@musicroom.local (FREE, Bob Jones, non-friend)');
}

main()
	.catch((err) => {
		console.error('[seed] failed', err);
		process.exit(1);
	})
	.finally(async () => {
		await prisma.$disconnect();
	});
