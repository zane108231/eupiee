const { MongoClient } = require('mongodb');

// MongoDB connection
const uri = process.env.MONGODB_URI || "mongodb://jihyowoonjohn_db_user:3icvEm0NBfO0rOKS@ac-79ph0wc-shard-00-00.svsx6vk.mongodb.net:27017/?ssl=true&replicaSet=atlas-l5kk3s-shard-0&authSource=admin";
const client = new MongoClient(uri);
let db = null;
let isConnected = false;

async function connectToMongoDB() {
    try {
        await client.connect();
        console.log("[euphire] Successfully connected to MongoDB!");

        // Get database name from URI or use default
        const dbName = uri.split('/').pop().split('?')[0] || 'euphire';
        db = client.db(dbName);
        isConnected = true;

        // Create indexes for performance
        await createIndexes();

        return client;
    } catch (err) {
        console.error("[euphire] MongoDB connection error:", err.message);
        throw err;
    }
}

async function disconnectFromMongoDB() {
    if (isConnected) {
        await client.close();
        isConnected = false;
        console.log("[euphire] Disconnected from MongoDB");
    }
}

async function createIndexes() {
    try {
        // Sessions collection indexes
        await db.collection('sessions').createIndex({ voiceChannelId: 1 }, { unique: true });
        await db.collection('sessions').createIndex({ botId: 1 });
        await db.collection('sessions').createIndex({ djUserId: 1 });
        await db.collection('sessions').createIndex({ guildId: 1 });

        // Guild data collection indexes
        await db.collection('guildData').createIndex({ guildId: 1 }, { unique: true });

        // User data collection indexes (for Last.fm)
        await db.collection('userData').createIndex({ userId: 1 }, { unique: true });

        // User stats collection indexes
        await db.collection('userStats').createIndex({ userId: 1 }, { unique: true });

        // Server stats collection indexes
        await db.collection('serverStats').createIndex({ userId: 1, guildId: 1 }, { unique: true });

        // Per-server listening time used for the 100-hour bot model milestone
        await db.collection('modelListeningStats').createIndex({ guildId: 1, userId: 1 }, { unique: true });
        await db.collection('modelListeningStats').createIndex({ guildId: 1, listeningMs: -1 });

        // Track stats collection indexes
        await db.collection('trackStats').createIndex({ userId: 1, trackId: 1 }, { unique: true });
        await db.collection('trackStats').createIndex({ userId: 1, listeningMs: -1 });

        // Shared listening collection indexes
        await db.collection('sharedListening').createIndex({ userId: 1, friendId: 1, guildId: 1 }, { unique: true });
        await db.collection('sharedListening').createIndex({ userId: 1, sharedMs: -1 });

        // Server stats profile ordering
        await db.collection('serverStats').createIndex({ userId: 1, listeningMs: -1 });

        // Durable stats outbox for background profile aggregation
        await db.collection('statsOutbox').createIndex(
            { processedAt: 1, nextAttemptAt: 1, createdAt: 1 }
        );
        await db.collection('statsOutbox').createIndex({ kind: 1 });

        // Active sessions collection indexes
        await db.collection('activeSessions').createIndex({ sessionId: 1 }, { unique: true });
        await db.collection('activeSessions').createIndex({ guildId: 1 });
        await db.collection('activeSessions').createIndex({ userId: 1 });

        // Music playback recovery and maintenance state
        const playbackSessions = db.collection('playbackSessions');
        await playbackSessions.createIndex(
            { guildId: 1, botId: 1 },
            { unique: true }
        );
        const playbackSessionIndexes = await playbackSessions.indexes();
        const legacyGuildIndex = playbackSessionIndexes.find(
            (index) =>
                index.unique &&
                index.key?.guildId === 1 &&
                Object.keys(index.key).length === 1
        );
        if (legacyGuildIndex) {
            await playbackSessions.dropIndex(legacyGuildIndex.name);
        }
        await playbackSessions.createIndex({ botId: 1 });
        await db.collection('recentTracks').createIndex({ userId: 1 }, { unique: true });
        await db.collection('playlistSelections').createIndex({ token: 1 }, { unique: true });
        await db.collection('playlistSelections').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
        await db.collection('systemState').createIndex({ key: 1 }, { unique: true });

        // Session participants collection indexes
        await db.collection('sessionParticipants').createIndex({ sessionId: 1, userId: 1 }, { unique: true });

        // Voice-channel aggregate stats used by profile/stat pages
        await db.collection('voiceSessionStats').createIndex({ voiceChannelId: 1 }, { unique: true });

        console.log("[euphire] MongoDB indexes created successfully");
    } catch (err) {
        console.error("[euphire] Error creating indexes:", err.message);
    }
}

function getDB() {
    if (!isConnected || !db) {
        throw new Error("MongoDB not connected. Call connectToMongoDB() first.");
    }
    return db;
}

function getMongoClient() {
    return client;
}

function isDBConnected() {
    return isConnected;
}

module.exports = {
    connectToMongoDB,
    disconnectFromMongoDB,
    getDB,
    getMongoClient,
    isDBConnected,
};
