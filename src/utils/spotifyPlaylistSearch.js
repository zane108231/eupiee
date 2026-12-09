const { Track } = require("riffy/build/structures/Track");

const SPOTIFY_OEMBED_URL = "https://open.spotify.com/oembed";
const SPOTIFY_PLAYLIST_PAGE_SIZE = 100;
const PLAYLIST_PAGE_CACHE_TTL_MS = 30000;
const MAX_CACHED_PLAYLIST_PAGES = 50;
const SPOTIFY_API_URL = String(
    process.env.SPOTIFY_API_URL || "http://localhost:8080"
).replace(/\/+$/, "");
const playlistPageCache = new Map();

async function readJsonResponse(response, operation) {
    let body;
    try {
        body = await response.json();
    } catch (error) {
        throw new Error(`Spotify ${operation} returned invalid JSON.`, {
            cause: error,
        });
    }

    if (!response.ok) {
        throw new Error(
            `Spotify ${operation} failed with HTTP ${response.status}.`
        );
    }
    return body;
}

function getSpotifyPlaylistId(value) {
    try {
        const url = new URL(value);
        if (
            !["open.spotify.com", "www.open.spotify.com"].includes(
                url.hostname
            )
        ) {
            return null;
        }
        const segments = url.pathname.split("/").filter(Boolean);
        if (/^intl-[a-z]{2}(?:-[a-z]{2})?$/i.test(segments[0] || "")) {
            segments.shift();
        }
        return segments[0] === "playlist" &&
            /^[a-z0-9]+$/i.test(segments[1] || "")
            ? segments[1]
            : null;
    } catch {
        return null;
    }
}

async function getSpotifyPlaylistMetadata(playlistUrl) {
    const playlistId = getSpotifyPlaylistId(playlistUrl);
    if (!playlistId) return null;

    const canonicalUrl = `https://open.spotify.com/playlist/${playlistId}`;
    const response = await fetch(
        `${SPOTIFY_OEMBED_URL}?${new URLSearchParams({ url: canonicalUrl })}`,
        { signal: AbortSignal.timeout(10000) }
    );
    const oembed = await readJsonResponse(response, "playlist oEmbed lookup");
    const thumbnailUrl = oembed.thumbnail_url;

    return {
        id: playlistId,
        name: oembed.title || null,
        url: canonicalUrl,
        artworkUrl:
            typeof thumbnailUrl === "string" &&
            /^https:\/\//i.test(thumbnailUrl)
                ? thumbnailUrl
                : null,
        trackCount: 0,
    };
}

async function searchSpotifyPlaylists(query, limit = 50) {
    const trimmedQuery = String(query || "").trim();
    if (!trimmedQuery) return [];

    const url = new URL(`${SPOTIFY_API_URL}/api/search`);
    url.searchParams.set("query", trimmedQuery);
    url.searchParams.set("type", "playlist");
    url.searchParams.set("limit", String(limit));

    const response = await fetch(url, {
        signal: AbortSignal.timeout(10000),
    });
    const body = await readJsonResponse(response, "playlist search");
    if (!Array.isArray(body.playlists)) {
        throw new Error("Spotify playlist search returned an invalid response.");
    }

    return body.playlists.filter(
        (playlist) =>
            playlist &&
            typeof playlist.name === "string" &&
            typeof playlist.url === "string"
    );
}

async function getSpotifyPlaylistData(playlistUrl, pagination = null) {
    const playlistId = getSpotifyPlaylistId(playlistUrl);
    if (!playlistId) {
        throw new Error("Provide a valid Spotify playlist URL.");
    }

    const url = new URL(`${SPOTIFY_API_URL}/api/playlist`);
    url.searchParams.set("url", playlistUrl);
    let cacheKey = null;
    if (pagination) {
        url.searchParams.set("offset", String(pagination.offset));
        url.searchParams.set("limit", String(pagination.limit));
        cacheKey = `${playlistId}:${pagination.offset}:${pagination.limit}`;
    }

    if (cacheKey) {
        const cached = playlistPageCache.get(cacheKey);
        if (cached && cached.expiresAt > Date.now()) {
            playlistPageCache.delete(cacheKey);
            playlistPageCache.set(cacheKey, cached);
            return cached.promise;
        }
        if (cached) playlistPageCache.delete(cacheKey);
    };

    const request = (async () => {
        const response = await fetch(url, {
            signal: AbortSignal.timeout(15000),
        });
        const body = await readJsonResponse(response, "playlist lookup");
        if (!Array.isArray(body.tracks)) {
            throw new Error("Spotify playlist lookup returned an invalid response.");
        }
        const reportedTrackCount = Number(body.trackCount);
        return {
            id: playlistId,
            name: typeof body.name === "string" ? body.name : null,
            tracks: body.tracks,
            offset: Number.isInteger(Number(body.offset))
                ? Number(body.offset)
                : null,
            trackCount:
                Number.isInteger(reportedTrackCount) && reportedTrackCount >= 0
                    ? reportedTrackCount
                    : body.tracks.length,
        };
    })();

    if (!cacheKey) return request;

    while (playlistPageCache.size >= MAX_CACHED_PLAYLIST_PAGES) {
        playlistPageCache.delete(playlistPageCache.keys().next().value);
    }

    const cacheEntry = {
        promise: request,
        expiresAt: Date.now() + PLAYLIST_PAGE_CACHE_TTL_MS,
    };
    playlistPageCache.set(cacheKey, cacheEntry);
    try {
        return await request;
    } catch (error) {
        if (playlistPageCache.get(cacheKey) === cacheEntry) {
            playlistPageCache.delete(cacheKey);
        }
        throw error;
    }
}

async function getSpotifyPlaylistTracks(playlistUrl) {
    const playlist = await getSpotifyPlaylistData(playlistUrl);
    return playlist.tracks;
}

async function getSpotifyPlaylistPage(
    riffy,
    requester,
    playlistUrl,
    page,
    pageSize = SPOTIFY_PLAYLIST_PAGE_SIZE
) {
    const pageNumber = Number(page);
    if (!Number.isInteger(pageNumber) || pageNumber < 1) {
        throw new Error("Playlist page must be a positive whole number.");
    }

    const offset = (pageNumber - 1) * pageSize;
    const playlist = await getSpotifyPlaylistData(playlistUrl, {
        offset,
        limit: pageSize,
    });
    const pageTracks =
        playlist.offset === offset
            ? playlist.tracks
            : playlist.tracks.slice(offset, offset + pageSize);
    if (!pageTracks.length) {
        return {
            tracks: [],
            playlistInfo: {
                name: playlist.name,
                url: `https://open.spotify.com/playlist/${playlist.id}`,
                trackCount: playlist.trackCount,
            },
        };
    }

    const nodes = [...(riffy.nodeMap?.values?.() || [])];
    const node =
        riffy.leastUsedNodes?.[0] ||
        nodes.find((candidate) => candidate.connected) ||
        nodes[0];
    if (!node) {
        throw new Error("No Lavalink node is available to load this playlist page.");
    }

    const tracks = pageTracks.map((item) => {
        const title = item.title || "Unknown track";
        const author = item.author || "Unknown artist";
        const uri = item.uri || null;
        const identifier =
            item.identifier ||
            (typeof uri === "string" ? uri.split(":").pop() : null);
        const rawData = {
            encoded: "",
            info: {
                identifier,
                isSeekable: true,
                author,
                length: Number(item.duration || item.length) || 0,
                isStream: false,
                title,
                uri,
                sourceName: "spotify",
                isrc: item.isrc || null,
                thumbnail: item.artworkUrl || null,
            },
            pluginInfo: {},
        };
        const track = new Track(rawData, requester, node);
        track.info.spotifyTitle = title;
        track.info.spotifyArtist = author;
        track.info.spotifyUrl = uri;
        track.info.spotifyArtworkUrl = item.artworkUrl || null;
        track.info.artworkUrl = item.artworkUrl || null;
        return track;
    });

    return {
        tracks,
        playlistInfo: {
            name: playlist.name,
            url: `https://open.spotify.com/playlist/${playlist.id}`,
            trackCount: playlist.trackCount,
        },
    };
}

async function getSpotifyPlaylistPageTracks(
    riffy,
    requester,
    playlistUrl,
    page,
    pageSize = SPOTIFY_PLAYLIST_PAGE_SIZE
) {
    const result = await getSpotifyPlaylistPage(
        riffy,
        requester,
        playlistUrl,
        page,
        pageSize
    );
    return result.tracks;
}

module.exports = {
    getSpotifyPlaylistTracks,
    getSpotifyPlaylistId,
    getSpotifyPlaylistPage,
    getSpotifyPlaylistPageTracks,
    getSpotifyPlaylistMetadata,
    searchSpotifyPlaylists,
    SPOTIFY_PLAYLIST_PAGE_SIZE,
};
