import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { connectDb, disconnectDb } from '../../src/config/db.js';
import { loadDotEnv } from '../../src/config/env.js';

let replSet = null;

/**
 * Connects tests to an isolated MongoDB replica set (uses TEST_MONGODB_URI if set,
 * otherwise starts an in-memory single-node replica set).
 */
export async function setupTestDb() {
  loadDotEnv();

  const externalUri = process.env.TEST_MONGODB_URI?.trim();
  if (externalUri) {
    await connectDb(externalUri, { requireReplicaSet: true, serverSelectionTimeoutMS: 30000 });
    const dbName = mongoose.connection.db?.databaseName || '';
    if (!dbName.toLowerCase().includes('test') && process.env.ALLOW_NON_TEST_DB !== 'true') {
      await disconnectDb();
      throw new Error(
        `Refusing to run destructive test suite against database "${dbName}". Include "test" in the TEST_MONGODB_URI database name.`
      );
    }
    return;
  }

  replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' }
  });
  await connectDb(replSet.getUri(), { requireReplicaSet: true });
}

export async function clearTestDb() {
  if (mongoose.connection.readyState !== 1) return;
  const collections = await mongoose.connection.db.collections();
  for (const collection of collections) {
    await collection.deleteMany({});
  }
}

export async function teardownTestDb() {
  await disconnectDb();
  if (replSet) {
    await replSet.stop();
    replSet = null;
  }
}
