const mongoose = require('mongoose');

const queueEntrySchema = new mongoose.Schema({
  queue: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Queue',
    required: true,
  },
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  tokenNumber: {
    type: String,
    required: true,
  },
  status: {
    type: String,
    enum: ['waiting', 'serving', 'completed', 'skipped', 'cancelled', 'closed'],
    default: 'waiting',
  },
  joinedAt: {
    type: Date,
    default: Date.now,
  },
  servedAt: {
    type: Date,
  },
}, { timestamps: true });

queueEntrySchema.index({ queue: 1, user: 1, status: 1 });

module.exports = mongoose.model('QueueEntry', queueEntrySchema);
