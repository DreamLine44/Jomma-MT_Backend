'use strict';

const mongoose = require('mongoose');

class MongoRateLimitStore {
  constructor({ prefix, collection = mongoose.connection.collection('rate_limit_buckets') }) {
    if (typeof prefix !== 'string' || !prefix) throw new Error('A rate-limit store prefix is required.');
    this.prefix = prefix;
    this.collection = collection;
    this.localKeys = false;
    this.windowMs = 0;
    this.ready = Promise.resolve();
  }

  init(options) {
    if (!Number.isSafeInteger(options.windowMs) || options.windowMs < 1) {
      throw new Error('A valid rate-limit window is required.');
    }
    this.windowMs = options.windowMs;
  }

  async increment(key) {
    await this.ready;
    const now = new Date();
    const resetTime = new Date(now.getTime() + this.windowMs);
    const id = `${this.prefix}:${key}`;
    const activeWindow = { $gt: ['$resetTime', now] };
    const update = [{
      $set: {
        totalHits: {
          $cond: [
            activeWindow,
            { $add: [{ $ifNull: ['$totalHits', 0] }, 1] },
            1
          ]
        },
        resetTime: { $cond: [activeWindow, '$resetTime', resetTime] },
        expiresAt: { $cond: [activeWindow, '$expiresAt', resetTime] }
      }
    }];

    let result;
    try {
      result = await this.collection.findOneAndUpdate(
        { _id: id },
        update,
        { upsert: true, returnDocument: 'after' }
      );
    } catch (error) {
      if (error.code !== 11000) throw error;
      result = await this.collection.findOneAndUpdate(
        { _id: id },
        update,
        { returnDocument: 'after' }
      );
    }

    const bucket = result?.value || result;
    if (!bucket || !Number.isSafeInteger(bucket.totalHits) || !(bucket.resetTime instanceof Date)) {
      throw new Error('MongoDB returned an invalid rate-limit bucket.');
    }
    return { totalHits: bucket.totalHits, resetTime: bucket.resetTime };
  }

  async decrement(key) {
    await this.ready;
    await this.collection.updateOne(
      { _id: `${this.prefix}:${key}`, resetTime: { $gt: new Date() }, totalHits: { $gt: 0 } },
      { $inc: { totalHits: -1 } }
    );
  }

  async get(key) {
    await this.ready;
    const bucket = await this.collection.findOne({ _id: `${this.prefix}:${key}` });
    if (!bucket || bucket.resetTime <= new Date()) return undefined;
    return { totalHits: bucket.totalHits, resetTime: bucket.resetTime };
  }

  async resetKey(key) {
    await this.ready;
    await this.collection.deleteOne({ _id: `${this.prefix}:${key}` });
  }

  async resetAll() {
    await this.ready;
    const escapedPrefix = this.prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    await this.collection.deleteMany({ _id: { $regex: `^${escapedPrefix}:` } });
  }

  async shutdown() {}
}

module.exports = MongoRateLimitStore;
