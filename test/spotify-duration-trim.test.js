const assert = require("node:assert/strict");
const test = require("node:test");
const {
    getSpotifyYoutubeTrimEndMs,
    resolveSpotifyTrackAudio,
} = require("../src/utils/search");
const {
    getSpotifyTrimEndTime,
    installLavalinkEndTimeSupport,
} = require("../src/utils/lavalinkEndTime");

test("only trims seekable YouTube matches with a significant duration excess", () => {
    const spotifyDurationMs = 180000;
    const youtubeTrack = {
        length: 200000,
        seekable: true,
        stream: false,
    };

    assert.equal(
        getSpotifyYoutubeTrimEndMs(spotifyDurationMs, youtubeTrack),
        spotifyDurationMs
    );
    assert.equal(
        getSpotifyYoutubeTrimEndMs(spotifyDurationMs, {
            ...youtubeTrack,
            length: 194999,
        }),
        null
    );
    assert.equal(
        getSpotifyYoutubeTrimEndMs(spotifyDurationMs, {
            ...youtubeTrack,
            isSeekable: false,
            seekable: false,
        }),
        null
    );
    assert.equal(getSpotifyYoutubeTrimEndMs(0, youtubeTrack), null);
});

test("stores the Spotify duration on a resolved Spotify-to-YouTube track", async () => {
    const youtubeDurationMs = 200000;
    const node = {
        name: "Main",
        connected: true,
        rest: {
            version: "v4",
            async makeRequest() {
                return {
                    loadType: "search",
                    data: [
                        {
                            encoded: "youtube-encoded-track",
                            info: {
                                identifier: "youtube-id",
                                isSeekable: true,
                                author: "LANY",
                                length: youtubeDurationMs,
                                isStream: false,
                                title: "13 LANY (Lyrics)",
                                uri: "https://youtube.com/watch?v=youtube-id",
                                sourceName: "youtube",
                            },
                        },
                    ],
                };
            },
        },
    };
    const riffy = {
        initiated: true,
        readyNodeNames: new Set(["Main"]),
        nodeMap: new Map([["Main", node]]),
        defaultSearchPlatform: "ytmsearch",
        emit() {},
    };
    const spotifyTrack = {
        track: "spotify-encoded-track",
        info: {
            sourceName: "spotify",
            title: "13",
            author: "LANY",
            length: 180000,
        },
    };

    await resolveSpotifyTrackAudio(riffy, spotifyTrack, { id: "requester" });

    assert.equal(spotifyTrack.track, "youtube-encoded-track");
    assert.equal(spotifyTrack.info.spotifyTrimEndMs, 180000);
});

test("passes Spotify trim end time to Lavalink when starting a v4 track", async () => {
    class FakeRest {
        async updatePlayer(options) {
            this.lastOptions = options;
            return options;
        }
    }

    installLavalinkEndTimeSupport(FakeRest);
    const player = {
        current: {
            info: { spotifyTrimEndMs: 180000 },
        },
    };
    const rest = new FakeRest();
    rest.version = "v4";
    rest.riffy = { players: new Map([["guild", player]]) };

    const options = {
        guildId: "guild",
        data: { track: { encoded: "encoded-track" } },
    };
    const request = await rest.updatePlayer(options);

    assert.equal(request.data.endTime, 180000);
    assert.equal(options.data.endTime, undefined);
    assert.equal(getSpotifyTrimEndTime({ info: { spotifyTrimEndMs: 0 } }), null);

    player.current = { info: {} };
    await rest.updatePlayer(options);
    assert.equal(rest.lastOptions.data.endTime, null);
});
