const assert = require("node:assert/strict");
const test = require("node:test");
const { shuffleQueueSegment } = require("../src/utils/playbackOptions");

test("background queue shuffling keeps an inserted next track in place", () => {
    const priorityTrack = { title: "Inserted track" };
    const otherTracks = [
        { title: "Playlist track 1" },
        { title: "Playlist track 2" },
        { title: "Playlist track 3" },
    ];
    const queue = [priorityTrack, ...otherTracks];

    shuffleQueueSegment(queue, 0, priorityTrack);

    assert.equal(queue[0], priorityTrack);
    assert.deepEqual(
        new Set(queue.slice(1)),
        new Set(otherTracks)
    );
});
