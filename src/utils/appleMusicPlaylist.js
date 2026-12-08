const { Track } = require("riffy/build/structures/Track");

const APPLE_MUSIC_HOSTS = new Set([
    "music.apple.com",
    "www.music.apple.com",
]);
const PLAYLIST_SCRIPT_PATTERN =
    /<script\b[^>]*id=["']?schema:music-playlist["']?[^>]*>([\s\S]*?)<\/script>/i;
const SERVER_DATA_SCRIPT_PATTERN =
    /<script\b[^>]*id=["']serialized-server-data["'][^>]*>([\s\S]*?)<\/script>/i;

function getAppleMusicPlaylistId(value) {
    try {
        const url = new URL(value);
        if (
            url.protocol !== "https:" ||
            !APPLE_MUSIC_HOSTS.has(url.hostname.toLowerCase())
        ) {
            return null;
        }

        const segments = url.pathname.split("/").filter(Boolean);
        const playlistIndex = segments.indexOf("playlist");
        const playlistId = segments[playlistIndex + 2];
        return playlistIndex >= 0 && /^pl\.[a-z0-9-]+$/i.test(playlistId || "")
            ? playlistId
            : null;
    } catch {
        return null;
    }
}

function readEmbeddedJson(html, pattern, description) {
    const match = html.match(pattern);
    if (!match) {
        throw new Error(`Apple Music playlist page is missing ${description}.`);
    }

    try {
        return JSON.parse(match[1]);
    } catch (error) {
        throw new Error(`Apple Music playlist ${description} is invalid JSON.`, {
            cause: error,
        });
    }
}

function findPlaylistTrackList(value, playlistId) {
    if (!value || typeof value !== "object") return null;
    if (
        typeof value.id === "string" &&
        value.id === `track-list - ${playlistId}` &&
        Array.isArray(value.items)
    ) {
        return value.items;
    }

    const values = Array.isArray(value) ? value : Object.values(value);
    for (const child of values) {
        const found = findPlaylistTrackList(child, playlistId);
        if (found) return found;
    }
    return null;
}

function getReadyNode(riffy) {
    const nodes = [...(riffy.nodeMap?.values?.() || [])];
    const isReady = (node) =>
        Boolean(
            node?.connected &&
                (!riffy.readyNodeNames ||
                    riffy.readyNodeNames.has(node.name))
        );
    return (
        riffy.leastUsedNodes?.find(isReady) ||
        nodes.find(isReady) ||
        null
    );
}

function getArtworkUrl(item) {
    const artwork = item?.artwork?.dictionary?.url;
    if (typeof artwork !== "string") return null;
    const url = artwork.replace("{w}x{h}bb.{f}", "600x600bb.jpg");
    return /^https:\/\//i.test(url) ? url : null;
}

async function getAppleMusicPlaylist(riffy, requester, playlistUrl) {
    const playlistId = getAppleMusicPlaylistId(playlistUrl);
    if (!playlistId) {
        throw new Error("Provide a valid Apple Music playlist URL.");
    }

    const response = await fetch(playlistUrl, {
        headers: { Accept: "text/html" },
        signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
        throw new Error(
            `Apple Music playlist lookup failed with HTTP ${response.status}.`
        );
    }

    const html = await response.text();
    const playlist = readEmbeddedJson(
        html,
        PLAYLIST_SCRIPT_PATTERN,
        "playlist metadata"
    );
    const serverData = readEmbeddedJson(
        html,
        SERVER_DATA_SCRIPT_PATTERN,
        "track data"
    );
    const items = findPlaylistTrackList(serverData, playlistId);
    if (!Array.isArray(items)) {
        throw new Error("Apple Music playlist track data could not be found.");
    }

    const node = getReadyNode(riffy);
    if (!node) {
        throw new Error("No Lavalink node is available to queue this playlist.");
    }

    const schemaTracks = Array.isArray(playlist.track)
        ? playlist.track
        : playlist.track
          ? [playlist.track]
          : [];
    const tracks = items.map((item, index) => {
        const schemaTrack = schemaTracks[index];
        const title = String(item?.title || schemaTrack?.name || "").trim();
        const author = String(
            item?.artistName ||
                item?.subtitleLinks?.[0]?.title ||
                schemaTrack?.byArtist?.name ||
                ""
        ).trim();
        const uri = schemaTrack?.url || item?.contentDescriptor?.url || null;
        const identifier =
            item?.contentDescriptor?.identifiers?.storeAdamID ||
            uri?.match(/\/(\d+)(?:\?.*)?$/)?.[1];
        if (!title || !author || !uri || !identifier) return null;

        const artworkUrl = getArtworkUrl(item);
        const track = new Track(
            {
                encoded: "",
                info: {
                    identifier,
                    isSeekable: true,
                    author,
                    length: Number(item.duration) || 0,
                    isStream: false,
                    title,
                    uri,
                    sourceName: "applemusic",
                    thumbnail: artworkUrl,
                },
                pluginInfo: {},
            },
            requester,
            node
        );
        track.info.spotifyTitle = title;
        track.info.spotifyArtist = author;
        track.info.spotifyUrl = uri;
        track.info.spotifyArtworkUrl = artworkUrl;
        track.info.artworkUrl = artworkUrl;
        return track;
    }).filter(Boolean);

    if (!tracks.length) {
        throw new Error("Apple Music playlist did not contain any readable tracks.");
    }

    const pageTitle = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "";
    const artwork = html.match(
        /<meta\s+property=["']og:image["']\s+content=["']([^"']+)["']/i
    )?.[1];
    const url = html.match(
        /<link\s+rel=["']canonical["']\s+href=["']([^"']+)["']/i
    )?.[1];

    return {
        loadType: "playlist",
        tracks,
        playlistInfo: {
            name: playlist.name || pageTitle.replace(/\s*-\s*Apple Music\s*$/i, "").trim(),
            url: url || playlistUrl,
            trackCount: Number(playlist.numTracks) || tracks.length,
            artworkUrl: artwork && /^https:\/\//i.test(artwork) ? artwork : null,
        },
    };
}

module.exports = {
    getAppleMusicPlaylistId,
    getAppleMusicPlaylist,
};
