import mongoose from 'mongoose';

/**
 * Connects Mongoose to MongoDB and verifies replica-set availability
 * so multi-document transactions can run safely.
 */
export async function connectDb(uri, { requireReplicaSet = true, serverSelectionTimeoutMS = 5000 } = {}) {
  if (!uri) {
    throw new Error('MONGODB_URI is required to connect to MongoDB.');
  }

  if (mongoose.connection.readyState === 1) {
    return mongoose.connection;
  }

  try {
    await mongoose.connect(uri, {
      serverSelectionTimeoutMS
    });
  } catch (err) {
    if (err?.syscall === 'querySrv') {
      throw new Error(
        `MongoDB SRV DNS lookup failed (${err.code}). Use MongoDB Atlas's standard non-SRV "mongodb://" connection string in .env instead of "mongodb+srv://".`
      );
    }
    throw err;
  }

  if (requireReplicaSet) {
    const status = await getDbHealth();
    if (!status.replicaSet) {
      await mongoose.disconnect();
      throw new Error(
        'MongoDB must run as a replica set to support multi-document transactions. See README.md.'
      );
    }
  }

  return mongoose.connection;
}

export async function disconnectDb() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}

/**
 * Inspects current MongoDB connection and replica-set status without throwing.
 */
export async function getDbHealth() {
  const readyState = mongoose.connection.readyState;
  if (readyState !== 1 || !mongoose.connection.db) {
    return {
      connected: false,
      replicaSet: false,
      replicaSetName: null
    };
  }

  try {
    const hello = await mongoose.connection.db.admin().command({ hello: 1 });
    return {
      connected: true,
      replicaSet: Boolean(hello.setName),
      replicaSetName: hello.setName || null
    };
  } catch {
    return {
      connected: false,
      replicaSet: false,
      replicaSetName: null
    };
  }
}
