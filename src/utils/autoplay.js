const { startIfIdle, markPlayerIdle, isActivelyPlaying } = require("./playback");
const {
    resolveSpotifyTrackAudio,
    getSpotifyTrackUrl,
    getTrackDisplayParts,
} = require("./search");
const { getDB, isDBConnected } = require("./database");
const { getTopTracks } = require("./mongoStats");

const API_KEY = process.env.LASTFM_API_KEY;

function cleanTrackName(title) {
    if (!title) return "";
    return title
        .replace(/\s*[\(\[](?:official\s*video|official\s*audio|official\s*music\s*video|lyrics?|visualizer|video|audio|remastered|hd|4k)[\)\]]/gi, "")
        .replace(/\s*ft\.?.*$/i, "")
        .replace(/\s*feat\.?.*$/i, "")
        .trim();
}

/**
 * Get recommended tracks from diverse similar artists (avoiding the same artist repeatedly)
 */
async function getRecommendations(artist, title, recentTitles = [], recentArtists = []) {
    if (!artist || !title) return [];
    const cleanTitle = cleanTrackName(title);
    const cleanArtist = artist.replace(/\s*-\s*Topic$/i, "").trim();
    const lowerCurrentArtist = cleanArtist.toLowerCase();

    const recentTitlesSet = new Set(recentTitles.map((t) => String(t || "").toLowerCase().trim()));
    const recentArtistsSet = new Set(recentArtists.map((a) => String(a || "").toLowerCase().trim()));
    recentArtistsSet.add(lowerCurrentArtist);

    const candidates = [];

    // 1. Try track.getsimilar (filter out same artist so we don't repeat the same artist)
    if (API_KEY) {
        try {
            const url = `https://ws.audioscrobbler.com/2.0/?method=track.getsimilar&artist=${encodeURIComponent(cleanArtist)}&track=${encodeURIComponent(cleanTitle)}&api_key=${API_KEY}&format=json&limit=15`;
            const res = await fetch(url);
            const data = await res.json();
            const tracks = data?.similartracks?.track;
            const trackList = Array.isArray(tracks) ? tracks : tracks ? [tracks] : [];
            if (trackList.length > 0) {
                for (const t of trackList) {
                    const tName = t.name;
                    const aName = (t.artist?.name || "").trim();
                    const lowerAName = aName.toLowerCase();
                    // Prioritize other artists to provide a diverse radio experience
                    if (tName && aName && lowerAName !== lowerCurrentArtist && !recentTitlesSet.has(tName.toLowerCase())) {
                        candidates.push({ title: tName, artist: aName });
                    }
                }
            }
        } catch (err) {
            console.error("[euphire] [Autoplay] track.getsimilar error:", err.message);
        }

        // 2. Query artist.getsimilar to find peer / similar artists and their top tracks
        if (candidates.length < 5) {
            try {
                const url = `https://ws.audioscrobbler.com/2.0/?method=artist.getsimilar&artist=${encodeURIComponent(cleanArtist)}&api_key=${API_KEY}&format=json&limit=8`;
                const res = await fetch(url);
                const data = await res.json();
                const similarArtists = data?.similarartists?.artist || [];
                const artistList = Array.isArray(similarArtists)
                    ? similarArtists
                    : [similarArtists];
                for (let i = 0; i < artistList.length; i += 3) {
                    await Promise.all(
                        artistList.slice(i, i + 3).map(async (sim) => {
                            const simName = (sim.name || "").trim();
                            if (!simName || simName.toLowerCase() === lowerCurrentArtist) return;

                            // Fetch top 2 tracks for this similar artist
                            try {
                                const tUrl = `https://ws.audioscrobbler.com/2.0/?method=artist.gettoptracks&artist=${encodeURIComponent(simName)}&api_key=${API_KEY}&format=json&limit=2`;
                                const tRes = await fetch(tUrl);
                                const tData = await tRes.json();
                                const topTracks = tData?.toptracks?.track || [];
                                const topTrackList = Array.isArray(topTracks)
                                    ? topTracks
                                    : [topTracks];
                                for (const t of topTrackList) {
                                    const tName = t.name;
                                    if (tName && !recentTitlesSet.has(tName.toLowerCase())) {
                                        candidates.push({ title: tName, artist: simName });
                                    }
                                }
                            } catch {}
                        })
                    );
                }
            } catch (err) {
                console.error("[euphire] [Autoplay] artist.getsimilar error:", err.message);
            }
        }
    }

    return candidates;
}

function getTrackInfo(track) {
    const info = track?.info;
    if (info?.title) return info;

    const title =
        track?.spotifyTitle ||
        track?.displayTitle ||
        track?.title ||
        null;
    if (!title) return null;

    return {
        title,
        author:
            track?.spotifyArtist ||
            track?.displayAuthor ||
            track?.author ||
            "",
        uri: track?.uri || track?.spotifyUrl || null,
    };
}

async function getRequesterRecentTracks(userId, limit = 15) {
    if (!userId || !isDBConnected()) return [];

    try {
        const recent = await getDB()
            .collection("recentTracks")
            .findOne({ userId: String(userId) });
        const tracks = Array.isArray(recent?.tracks) ? recent.tracks : [];
        return tracks
            .slice(-limit)
            .reverse()
            .map((track) => {
                const info = getTrackInfo(track);
                return info ? { ...track, info } : null;
            })
            .filter(Boolean);
    } catch (error) {
        console.error(
            `[euphire] Could not load autoplay history for user ${userId}:`,
            error.message
        );
        return [];
    }
}

async function getRequesterRecentTrack(userId) {
    const tracks = await getRequesterRecentTracks(userId, 1);
    return tracks[0] || null;
}

function seedKey(title, artist) {
    return `${String(artist || "").toLowerCase()}::${String(title || "").toLowerCase()}`;
}

function normalizeAutoplayTitle(title) {
    return cleanTrackName(title)
        .toLowerCase()
        .replace(/\s*[([][^\])]*[\])]/g, " ")
        .replace(
            /\b(radio edit|remaster(?:ed)?|live|acoustic|official|video|audio|lyrics?|hd|4k|edit|version|mix|single|album version)\b/g,
            " "
        )
        .replace(/[^a-z0-9]+/g, " ")
        .trim();
}

function sameArtistKey(artist) {
    return String(artist || "")
        .toLowerCase()
        .replace(/\s*-\s*topic$/i, "")
        .trim();
}

const RECENT_PLAYED_KEYS_LIMIT = 300;

function getYoutubeVideoId(uri) {
    const match = String(uri || "").match(
        /(?:youtube\.com\/(?:watch\?[^ ]*v=|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/
    );
    return match ? match[1] : null;
}

function getDedupTitleKey(title, artist) {
    const normalizedTitle = normalizeAutoplayTitle(title);
    if (!normalizedTitle) return null;
    return `t:${normalizeAutoplayTitle(artist)}::${normalizedTitle}`;
}

function getTrackDedupKeys(track) {
    const keys = new Set();
    const info = track?.info || {};

    try {
        const spotifyUrl = getSpotifyTrackUrl(track);
        const spotifyMatch =
            spotifyUrl && spotifyUrl.match(/track\/([A-Za-z0-9]+)/);
        if (spotifyMatch) keys.add(`sp:${spotifyMatch[1]}`);
    } catch {}

    const videoId = getYoutubeVideoId(info.uri);
    if (videoId) keys.add(`yt:${videoId}`);

    let title = info.spotifyTitle || null;
    let artist = info.spotifyArtist || null;
    if (!title || !artist) {
        const parts = getTrackDisplayParts(track);
        title = title || parts.title;
        artist = artist || parts.author;
    }
    const titleKey = getDedupTitleKey(title, artist);
    if (titleKey) keys.add(titleKey);

    return [...keys];
}

function getRecentPlayedKeys(guildData) {
    const keys = guildData?.autoplayRecentKeys;
    return new Set(Array.isArray(keys) ? keys : []);
}

function isRecentlyPlayedTrack(guildData, track) {
    const recent = getRecentPlayedKeys(guildData);
    if (!recent.size || !track) return false;
    return getTrackDedupKeys(track).some((key) => recent.has(key));
}

function isRecentlyPlayedCandidate(guildData, candidate) {
    const recent = getRecentPlayedKeys(guildData);
    if (!recent.size || !candidate) return false;
    const key = getDedupTitleKey(
        candidate.title || candidate.info?.title,
        candidate.artist || candidate.info?.author
    );
    return key ? recent.has(key) : false;
}

function recordPlayedTrackKeys(guildData, track) {
    if (!guildData || !track) return;
    const keys = getTrackDedupKeys(track);
    if (!keys.length) return;
    const existing = Array.isArray(guildData.autoplayRecentKeys)
        ? guildData.autoplayRecentKeys
        : [];
    const merged = [...existing];
    for (const key of keys) {
        const index = merged.indexOf(key);
        if (index !== -1) merged.splice(index, 1);
        merged.push(key);
    }
    guildData.autoplayRecentKeys = merged.slice(-RECENT_PLAYED_KEYS_LIMIT);
}

function addSeed(seeds, title, artist, weight = 1) {
    let cleanTitle = cleanTrackName(title);
    let cleanArtist = String(artist || "")
        .replace(/\s*-\s*Topic$/i, "")
        .trim();

    if (cleanTitle.includes(" - ")) {
        const [prefix, ...rest] = cleanTitle.split(" - ");
        const suffix = rest.join(" - ").trim();
        const prefixLower = prefix.trim().toLowerCase();
        if (
            suffix &&
            (!cleanArtist ||
                prefixLower === cleanArtist.toLowerCase() ||
                cleanTitle
                    .toLowerCase()
                    .startsWith(`${cleanArtist.toLowerCase()} - `))
        ) {
            if (!cleanArtist) cleanArtist = prefix.trim();
            cleanTitle = suffix;
        }
    }

    if (!cleanTitle || !cleanArtist || /^unknown/i.test(cleanArtist)) return;

    const key = seedKey(cleanTitle, cleanArtist);
    const existing = seeds.get(key);
    const nextWeight = Math.max(1, Number(weight) || 1);
    if (existing) {
        existing.weight = Math.max(existing.weight, nextWeight);
    } else {
        seeds.set(key, {
            title: cleanTitle,
            artist: cleanArtist,
            weight: nextWeight,
        });
    }
}

function shuffleArray(array) {
    const result = [...array];
    for (let i = result.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
}

function weightedSample(items, count = 1) {
    const pool = items
        .map((item) => ({ ...item, weight: Math.max(1, Number(item.weight) || 1) }))
        .filter((item) => item.title && item.artist);
    const picked = [];

    while (pool.length > 0 && picked.length < count) {
        const total = pool.reduce((sum, item) => sum + item.weight, 0);
        let cursor = Math.random() * total;
        let index = 0;
        for (; index < pool.length; index += 1) {
            cursor -= pool[index].weight;
            if (cursor <= 0) break;
        }
        picked.push(pool.splice(Math.min(index, pool.length - 1), 1)[0]);
    }

    return picked;
}

async function getVoiceChannelTopTracks(voiceChannelId, limit = 20) {
    if (!voiceChannelId || !isDBConnected()) return [];

    try {
        const doc = await getDB()
            .collection("voiceSessionStats")
            .findOne({ voiceChannelId: String(voiceChannelId) });
        const tracks = doc?.tracks;
        if (!tracks || typeof tracks !== "object") return [];

        return Object.values(tracks)
            .map((track) => ({
                title: track?.trackTitle,
                artist: track?.trackArtist,
                weight: Math.max(1, Number(track?.playCount) || 1),
            }))
            .filter((track) => track.title && track.artist)
            .sort((a, b) => b.weight - a.weight)
            .slice(0, limit);
    } catch (error) {
        console.error(
            `[euphire] Could not load voice-channel autoplay history for ${voiceChannelId}:`,
            error.message
        );
        return [];
    }
}

async function getAutoplaySeedTracks(player, guildData = {}) {
    const seeds = new Map();
    const userId = player.autoplayRequesterId
        ? String(player.autoplayRequesterId)
        : null;

    const endedTracks = [player.previous, player.current]
        .map((track, index) => {
            const info = getTrackInfo(track);
            return info ? { info, weight: index === 0 ? 12 : 9 } : null;
        })
        .filter(Boolean);

    for (const track of endedTracks) {
        addSeed(seeds, track.info.title, track.info.author, track.weight);
    }

    if (endedTracks.length === 0) {
        const lastTrack = await getRequesterRecentTrack(userId);
        if (lastTrack?.info) {
            addSeed(
                seeds,
                lastTrack.info.title,
                lastTrack.info.author,
                12
            );
        }
    }

    const previousTracks = Array.isArray(guildData.previousTracks)
        ? guildData.previousTracks
        : [];
    for (const track of previousTracks.slice(-12)) {
        const info = getTrackInfo(track);
        if (info) addSeed(seeds, info.title, info.author, 5);
    }

    if (userId) {
        try {
            const topTracks = await getTopTracks(userId, 40);
            for (const track of topTracks) {
                const listeningHours = Math.min(
                    (Number(track.listeningMs) || 0) / 3600000,
                    24
                );
                const weight =
                    2 +
                    (Number(track.playCount) || 0) * 2 +
                    listeningHours * 0.5;
                addSeed(
                    seeds,
                    track.trackTitle,
                    track.trackArtist,
                    weight
                );
            }
        } catch (error) {
            console.error(
                `[euphire] Could not load profile autoplay seeds for user ${userId}:`,
                error.message
            );
        }

        const recentTracks = await getRequesterRecentTracks(userId, 20);
        for (const track of recentTracks) {
            if (track.info) {
                addSeed(seeds, track.info.title, track.info.author, 7);
            }
        }
    }

    const voiceTracks = await getVoiceChannelTopTracks(
        player.voiceChannel,
        20
    );
    for (const track of voiceTracks) {
        addSeed(seeds, track.title, track.artist, track.weight + 2);
    }

    return [...seeds.values()]
        .sort((a, b) => b.weight - a.weight)
        .slice(0, 80);
}

async function getUnseededTrack(
    client,
    guildId,
    requester = client.user,
    recentTitleSet = null
) {
    const isRecent = (track) =>
        recentTitleSet?.has(normalizeAutoplayTitle(track?.info?.title));

    try {
        const queries = shuffleArray([
            "popular songs",
            "top hits",
            "trending songs",
            "viral hits",
        ]).slice(0, 3);

        for (const query of queries) {
            const result = await client.riffy.resolve({
                query,
                source: "spsearch",
                requester,
            });
            const candidates = shuffleArray(
                (result?.tracks || [])
                    .slice(0, 12)
                    .filter((track) => !isRecent(track))
            );
            for (const candidate of candidates.slice(0, 6)) {
                const playableTrack = await resolvePlayableTrack(
                    client,
                    candidate,
                    requester
                );
                if (playableTrack) return playableTrack;
            }
        }
    } catch (error) {
        console.error(
            `[euphire] Could not find a starting track for autoplay in guild ${guildId}:`,
            error.message
        );
    }

    for (const query of shuffleArray([
        "popular songs",
        "top hits",
        "trending music",
    ]).slice(0, 2)) {
        const track = await resolveYoutubeTrack(
            client,
            { title: query },
            requester,
            recentTitleSet
        );
        if (track) return track;
    }

    return null;
}

function getAutoplayRequester(client, player) {
    return player.autoplayRequesterId
        ? { id: String(player.autoplayRequesterId) }
        : client.user;
}

function isAutoplayBlocked(player) {
    return Boolean(
        player?._stoppingPlayer ||
            player?._restoringSession ||
            player?._cancelPendingResume
    );
}

function isPlayerBusy(player) {
    return Boolean(
        player &&
            (player.playing ||
                player.paused ||
                player._euphireActiveTrack ||
                player._pendingPlaybackStart ||
                player._pendingResumeSnapshot ||
                isActivelyPlaying(player))
    );
}

async function resolvePlayableTrack(client, track, requester) {
    if (!track) return null;

    try {
        const playableTrack = await resolveSpotifyTrackAudio(
            client.riffy,
            track,
            requester
        );
        if (!playableTrack) return null;
        if (playableTrack.info && !playableTrack.info.requester) {
            playableTrack.info.requester = requester;
        }
        return playableTrack;
    } catch (error) {
        console.error(
            `[euphire] Autoplay audio resolution failed for "${track?.info?.title || "Unknown"}":`,
            error.message
        );
        return null;
    }
}

async function resolveYoutubeTrack(
    client,
    candidate,
    requester,
    recentTitleSet = null
) {
    const title = candidate?.title || candidate?.info?.title;
    const artist = candidate?.artist || candidate?.info?.author;
    if (!title) return null;

    const query = `${title} ${artist || ""}`.trim();
    try {
        const result = await client.riffy.resolve({
            query,
            source: "ytsearch",
            requester,
        });
        const tracks = result?.tracks || [];
        const track = recentTitleSet
            ? tracks.find(
                  (item) =>
                      !recentTitleSet.has(
                          normalizeAutoplayTitle(item.info?.title)
                      )
              )
            : tracks[0];
        if (!track) return null;
        if (track.info && !track.info.requester) {
            track.info.requester = requester;
        }
        return track;
    } catch (error) {
        console.error(
            `[euphire] Autoplay YouTube resolution failed for "${title}":`,
            error.message
        );
        return null;
    }
}

/**
 * Trigger autoplay when queue ends.
 * Enqueues a diverse recommended track and starts playback without an extra announcement embed.
 * The standard "Started playing" player UI will naturally display on trackStart.
 */
async function performAutoplay(client, player, guildData = {}) {
    if (!player?.autoplayEnabled) return false;
    if (!player.voiceChannel) return false;
    if (isAutoplayBlocked(player) || isPlayerBusy(player)) return false;
    if (typeof player.queue?.add !== "function") return false;

    const requester = getAutoplayRequester(client, player);
    console.log(`[euphire] Autoplay triggered for guild ${player.guildId}`);

    const previousTracks = Array.isArray(guildData.previousTracks)
        ? guildData.previousTracks
        : [];
    const recentTitles = previousTracks
        .map((t) => t.info?.title || t.title)
        .filter(Boolean);
    const recentArtists = previousTracks
        .map((t) => t.info?.author || t.author)
        .filter(Boolean);
    const endedTrackInfos = [player.previous, player.current]
        .map((track) => getTrackInfo(track))
        .filter(Boolean);
    for (const info of endedTrackInfos) {
        if (info.title) recentTitles.push(info.title);
        if (info.author) recentArtists.push(info.author);
    }
    const recentTitleSet = new Set(
        recentTitles
            .map((title) => normalizeAutoplayTitle(title))
            .filter(Boolean)
    );

    const seedTracks = await getAutoplaySeedTracks(player, guildData);
    const seedsForRecommendations = API_KEY
        ? weightedSample(seedTracks, 2)
        : [];
    const candidateMap = new Map();

    for (const seed of seedsForRecommendations) {
        const recommendations = await getRecommendations(
            seed.artist,
            seed.title,
            [...recentTitles, seed.title],
            recentArtists
        );
        for (const candidate of recommendations) {
            const key = seedKey(
                normalizeAutoplayTitle(candidate.title) || candidate.title,
                candidate.artist
            );
            if (!candidateMap.has(key)) {
                candidateMap.set(key, candidate);
            }
        }
    }

    const seedsForHistory = seedsForRecommendations.length
        ? seedsForRecommendations
        : weightedSample(seedTracks, 2);
    const historyCandidateMap = new Map();

    for (const seed of seedsForHistory) {
        const seedArtistKey = sameArtistKey(seed.artist);
        const seedTitleKey = normalizeAutoplayTitle(seed.title);
        const sameArtistPool = seedTracks.filter(
            (item) =>
                sameArtistKey(item.artist) === seedArtistKey &&
                normalizeAutoplayTitle(item.title) !== seedTitleKey &&
                !recentTitleSet.has(normalizeAutoplayTitle(item.title))
        );
        for (const item of weightedSample(sameArtistPool, 3)) {
            const key = seedKey(
                normalizeAutoplayTitle(item.title) || item.title,
                item.artist
            );
            if (!candidateMap.has(key) && !historyCandidateMap.has(key)) {
                historyCandidateMap.set(key, {
                    title: item.title,
                    artist: item.artist,
                    history: true,
                });
            }
        }
    }

    const candidates = [
        ...shuffleArray([...candidateMap.values()]),
        ...shuffleArray([...historyCandidateMap.values()]),
    ];
    const radioSeeds = weightedSample(seedTracks, 3);

    let chosenTrack = null;
    let audioResolutionAttempts = 0;
    let searchAttempts = 0;
    const maxAudioResolutionAttempts = 4;
    const maxSearchAttempts = 8;
    const resolveNextPlayable = async (track) => {
        if (!track || audioResolutionAttempts >= maxAudioResolutionAttempts) {
            return null;
        }
        audioResolutionAttempts += 1;
        return resolvePlayableTrack(client, track, requester);
    };

    // Try resolving shuffled candidates via Riffy (spsearch)
    for (const cand of candidates) {
        if (
            audioResolutionAttempts >= maxAudioResolutionAttempts ||
            searchAttempts >= maxSearchAttempts
        ) {
            break;
        }
        if (isRecentlyPlayedCandidate(guildData, cand)) continue;
        searchAttempts += 1;
        if (cand.history) {
            if (audioResolutionAttempts >= maxAudioResolutionAttempts) break;
            audioResolutionAttempts += 1;
            const resolved = await resolveYoutubeTrack(
                client,
                cand,
                requester,
                recentTitleSet
            );
            if (resolved && !isRecentlyPlayedTrack(guildData, resolved)) {
                chosenTrack = resolved;
                break;
            }
            continue;
        }
        try {
            const query = `${cand.title} ${cand.artist}`;
            const res = await client.riffy.resolve({
                query: query,
                source: "spsearch",
                requester,
            });
            if (res?.tracks?.length > 0) {
                const valid =
                    res.tracks.find(
                        (t) =>
                            !recentTitleSet.has(
                                normalizeAutoplayTitle(t.info?.title)
                            )
                    ) || null;

                if (valid) {
                    const resolved = await resolveNextPlayable(valid);
                    if (resolved && !isRecentlyPlayedTrack(guildData, resolved)) {
                        chosenTrack = resolved;
                        break;
                    }
                }
            }
        } catch (err) {
            // continue searching next candidate
        }
    }

    // Fallback: search radio mixes seeded from the listener's history
    for (const seed of radioSeeds) {
        if (chosenTrack) break;
        const radioArtist = String(seed?.artist || "").trim();
        if (!radioArtist) continue;
        const radioAvoidArtist = radioArtist.toLowerCase();
        try {
            const res = await client.riffy.resolve({
                query: `${radioArtist} radio`,
                source: "spsearch",
                requester,
            });
            if (res?.tracks?.length > 0) {
                const isRecent = (track) =>
                    recentTitleSet.has(normalizeAutoplayTitle(track.info?.title));
                const found =
                    res.tracks.find(
                        (t) =>
                            String(t.info?.author || "")
                                .toLowerCase()
                                .trim() !== radioAvoidArtist &&
                            !isRecent(t)
                    ) || res.tracks.find((t) => !isRecent(t));
                if (found) {
                    const resolved = await resolveNextPlayable(found);
                    if (resolved && !isRecentlyPlayedTrack(guildData, resolved)) {
                        chosenTrack = resolved;
                    }
                }
            }
        } catch (error) {
            console.error(
                `[euphire] Autoplay radio search failed for "${radioArtist}":`,
                error.message
            );
        }
    }

    if (!chosenTrack) {
        const replaySeeds = weightedSample(
            seedTracks.filter(
                (seed) =>
                    !recentTitleSet.has(normalizeAutoplayTitle(seed.title))
            ),
            6
        );
        for (const seed of replaySeeds) {
            if (isRecentlyPlayedCandidate(guildData, seed)) continue;
            const resolved = await resolveYoutubeTrack(
                client,
                seed,
                requester,
                recentTitleSet
            );
            if (resolved && !isRecentlyPlayedTrack(guildData, resolved)) {
                chosenTrack = resolved;
                break;
            }
        }
    }

    if (!chosenTrack) {
        const unseeded = await getUnseededTrack(
            client,
            player.guildId,
            requester,
            recentTitleSet
        );
        if (unseeded && !isRecentlyPlayedTrack(guildData, unseeded)) {
            chosenTrack = unseeded;
        }
    }

    if (!chosenTrack) {
        console.log(
            `[euphire] Autoplay: could not resolve a track for guild ${player.guildId} ` +
                `(seeds=${seedTracks.length}, candidates=${candidates.length})`
        );
        return false;
    }

    console.log(`[euphire] Autoplay resolved: "${chosenTrack.info?.title}" by "${chosenTrack.info?.author}"`);
    if (
        !player.autoplayEnabled ||
        isAutoplayBlocked(player) ||
        isPlayerBusy(player)
    ) {
        return false;
    }

    if (chosenTrack.info) {
        chosenTrack.info.preferSpotifyDisplay = true;
    }

    // Add track to queue and play immediately
    player.queue.add(chosenTrack);
    guildData.cannotSendPlayer = false;
    await startIfIdle(player);

    if (!player.playing && !player.paused) {
        if (
            typeof player.queue.indexOf === "function" &&
            typeof player.queue.splice === "function"
        ) {
            const queuedIndex = player.queue.indexOf(chosenTrack);
            if (queuedIndex !== -1) {
                player.queue.splice(queuedIndex, 1);
            }
        }
        return false;
    }

    // No separate announcement message sent as requested.
    // The regular "Started playing" card will display via trackStart.
    return true;
}

async function handleAutoplay(client, player, guildData = {}) {
    if (!player?.autoplayEnabled || !player.voiceChannel) return false;
    if (player._autoplayPending) return player._autoplayPending;

    const pending = Promise.resolve().then(() =>
        performAutoplay(client, player, guildData)
    );
    player._autoplayPending = pending;

    try {
        return await pending;
    } finally {
        if (player._autoplayPending === pending) {
            delete player._autoplayPending;
        }
    }
}

async function startAutoplayIfIdle(client, player, guildData) {
    if (
        !player?.autoplayEnabled ||
        !player.voiceChannel ||
        player.playing ||
        player.paused ||
        player._pendingPlaybackStart ||
        player._pendingResumeSnapshot ||
        isAutoplayBlocked(player)
    ) {
        return false;
    }

    if (player._euphireActiveTrack && player.queue?.length) {
        return false;
    }

    markPlayerIdle(player);
    if (player.queue?.length) {
        await startIfIdle(player);
        return Boolean(player.playing || player.paused);
    }

    return handleAutoplay(client, player, guildData);
}

module.exports = {
    getRecommendations,
    handleAutoplay,
    startAutoplayIfIdle,
    recordPlayedTrackKeys,
};
