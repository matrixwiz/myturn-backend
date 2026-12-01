const Queue = require('../models/Queue');
const QueueEntry = require('../models/QueueEntry');

const getQueueStats = async (queueId) => {
  const [waitingCount, servingEntry] = await Promise.all([
    QueueEntry.countDocuments({ queue: queueId, status: 'waiting' }),
    QueueEntry.findOne({ queue: queueId, status: 'serving' }).sort({ joinedAt: 1 }),
  ]);

  return {
    waitingCount,
    currentlyServing: servingEntry ? servingEntry.tokenNumber : null,
  };
};

const settleQueueEntriesOnClose = async (queueId) => {
  const now = new Date();
  await QueueEntry.updateMany(
    { queue: queueId, status: 'serving' },
    { $set: { status: 'completed', servedAt: now } }
  );
  await QueueEntry.updateMany(
    { queue: queueId, status: 'waiting' },
    { $set: { status: 'closed', servedAt: now } }
  );
};

exports.createQueue = async (req, res) => {
  try {
    const { name, location, description, prefix } = req.body;

    if (!name || !location || !prefix) {
      return res.status(400).json({ message: 'Name, location, and prefix are required' });
    }

    const queue = await Queue.create({
      name,
      location,
      description,
      prefix: prefix.toUpperCase(),
      createdBy: req.user._id,
    });

    res.status(201).json(queue);
  } catch (error) {
    res.status(500).json({ message: 'Server error' });
  }
};

exports.getQueues = async (req, res) => {
  try {
    const queues = await Queue.find({ status: 'open' })
      .populate('createdBy', 'name')
      .sort({ createdAt: -1 });
    const queuesWithCounts = await Promise.all(
      queues.map(async (queue) => {
        const stats = await getQueueStats(queue._id);
        return {
          ...queue.toObject(),
          ...stats,
        };
      })
    );
    res.json(queuesWithCounts);
  } catch (error) {
    res.status(500).json({ message: 'Server error' });
  }
};

exports.getQueueById = async (req, res) => {
  try {
    const queue = await Queue.findById(req.params.id).populate('createdBy', 'name');
    if (!queue) {
      return res.status(404).json({ message: 'Queue not found' });
    }

    const stats = await getQueueStats(queue._id);

    res.json({ ...queue.toObject(), ...stats });
  } catch (error) {
    res.status(500).json({ message: 'Server error' });
  }
};

exports.updateQueue = async (req, res) => {
  try {
    const queue = await Queue.findById(req.params.id);
    if (!queue) {
      return res.status(404).json({ message: 'Queue not found' });
    }

    if (queue.createdBy.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Not authorized to update this queue' });
    }

    const { name, location, description, status } = req.body;
    if (name) queue.name = name;
    if (location) queue.location = location;
    if (description !== undefined) queue.description = description;
    if (status) queue.status = status;

    await queue.save();

    if (status === 'closed') {
      await settleQueueEntriesOnClose(queue._id);
    }

    const stats = await getQueueStats(queue._id);
    res.json({ ...queue.toObject(), ...stats });
  } catch (error) {
    res.status(500).json({ message: 'Server error' });
  }
};

exports.deleteQueue = async (req, res) => {
  try {
    const queue = await Queue.findById(req.params.id);
    if (!queue) {
      return res.status(404).json({ message: 'Queue not found' });
    }

    if (queue.createdBy.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Not authorized to delete this queue' });
    }

    await QueueEntry.deleteMany({ queue: queue._id });
    await Queue.findByIdAndDelete(queue._id);

    res.json({ message: 'Queue deleted' });
  } catch (error) {
    res.status(500).json({ message: 'Server error' });
  }
};

exports.joinQueue = async (req, res) => {
  try {
    const queue = await Queue.findById(req.params.id);
    if (!queue) {
      return res.status(404).json({ message: 'Queue not found' });
    }

    if (queue.status !== 'open') {
      return res.status(400).json({ message: 'Queue is not open' });
    }

    if (queue.createdBy.toString() === req.user._id.toString()) {
      return res.status(400).json({ message: 'Queue creator cannot join their own queue' });
    }

    const existingEntry = await QueueEntry.findOne({
      queue: queue._id,
      user: req.user._id,
      status: { $in: ['waiting', 'serving'] },
    });

    if (existingEntry) {
      return res.status(400).json({ message: 'You are already in this queue' });
    }

    const updatedQueue = await Queue.findOneAndUpdate(
      { _id: queue._id, status: 'open' },
      { $inc: { currentToken: 1 } },
      { new: true }
    );

    if (!updatedQueue) {
      return res.status(400).json({ message: 'Queue is not open' });
    }

    const tokenNumber = `${updatedQueue.prefix}${String(updatedQueue.currentToken).padStart(3, '0')}`;

    let entry = await QueueEntry.create({
      queue: updatedQueue._id,
      user: req.user._id,
      tokenNumber,
      status: 'waiting',
    });

    const hasServing = await QueueEntry.exists({
      queue: updatedQueue._id,
      status: 'serving',
    });

    if (!hasServing) {
      const oldestWaiting = await QueueEntry.findOne({
        queue: updatedQueue._id,
        status: 'waiting',
      }).sort({ joinedAt: 1, _id: 1 });

      if (oldestWaiting && oldestWaiting._id.toString() === entry._id.toString()) {
        entry.status = 'serving';
        await entry.save();
      }
    }

    const waitingCount = await QueueEntry.countDocuments({
      queue: updatedQueue._id,
      status: 'waiting',
    });

    const peopleAhead = entry.status === 'waiting'
      ? await QueueEntry.countDocuments({
          queue: updatedQueue._id,
          status: 'waiting',
          joinedAt: { $lt: entry.joinedAt },
        })
      : 0;

    res.status(201).json({
      entry,
      queue: {
        currentToken: updatedQueue.currentToken,
        prefix: updatedQueue.prefix,
        status: updatedQueue.status,
      },
      peopleAhead,
      waitingCount,
    });
  } catch (error) {
    res.status(500).json({ message: 'Server error' });
  }
};

exports.leaveQueue = async (req, res) => {
  try {
    const entry = await QueueEntry.findOne({
      queue: req.params.id,
      user: req.user._id,
      status: { $in: ['waiting', 'serving'] },
    });

    if (!entry) {
      return res.status(404).json({ message: 'You are not in this queue' });
    }

    entry.status = 'cancelled';
    await entry.save();

    res.json({ message: 'Left queue successfully' });
  } catch (error) {
    res.status(500).json({ message: 'Server error' });
  }
};

exports.getQueueStatus = async (req, res) => {
  try {
    const queue = await Queue.findById(req.params.id);
    if (!queue) {
      return res.status(404).json({ message: 'Queue not found' });
    }

    if (queue.status === 'closed') {
      await settleQueueEntriesOnClose(queue._id);
    }

    const entry = await QueueEntry.findOne({
      queue: queue._id,
      user: req.user._id,
      status: { $in: ['waiting', 'serving', 'completed', 'skipped', 'closed'] },
    }).sort({ createdAt: -1 });

    const { waitingCount, currentlyServing } = await getQueueStats(queue._id);

    let peopleAhead = 0;
    if (entry && entry.status === 'waiting') {
      peopleAhead = await QueueEntry.countDocuments({
        queue: queue._id,
        status: 'waiting',
        joinedAt: { $lt: entry.joinedAt },
      });
    }

    res.json({
      queue: {
        _id: queue._id,
        name: queue.name,
        location: queue.location,
        description: queue.description,
        prefix: queue.prefix,
        currentToken: queue.currentToken,
        status: queue.status,
        createdBy: queue.createdBy,
      },
      myEntry: entry,
      peopleAhead,
      waitingCount,
      currentlyServing,
    });
  } catch (error) {
    res.status(500).json({ message: 'Server error' });
  }
};

exports.callNext = async (req, res) => {
  try {
    const queue = await Queue.findById(req.params.id);
    if (!queue) {
      return res.status(404).json({ message: 'Queue not found' });
    }

    if (queue.createdBy.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Not authorized' });
    }

    if (queue.status !== 'open') {
      return res.status(400).json({ message: 'Queue is closed. Reopen the queue to call next.' });
    }

    await QueueEntry.updateMany(
      { queue: queue._id, status: 'serving' },
      { $set: { status: 'completed', servedAt: new Date() } }
    );

    const nextEntry = await QueueEntry.findOne({
      queue: queue._id,
      status: 'waiting',
    }).sort({ joinedAt: 1 });

    if (!nextEntry) {
      return res.json({ message: 'No more users waiting', currentlyServing: null });
    }

    nextEntry.status = 'serving';
    await nextEntry.save();

    const waitingCount = await QueueEntry.countDocuments({
      queue: queue._id,
      status: 'waiting',
    });

    res.json({
      message: `Now serving ${nextEntry.tokenNumber}`,
      currentlyServing: nextEntry,
      waitingCount,
    });
  } catch (error) {
    res.status(500).json({ message: 'Server error' });
  }
};

exports.removeUser = async (req, res) => {
  try {
    const queue = await Queue.findById(req.params.id);
    if (!queue) {
      return res.status(404).json({ message: 'Queue not found' });
    }

    if (queue.createdBy.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Not authorized' });
    }

    const { entryId } = req.body;
    const entry = await QueueEntry.findById(entryId);
    if (!entry || entry.queue.toString() !== queue._id.toString()) {
      return res.status(404).json({ message: 'Entry not found' });
    }

    entry.status = 'cancelled';
    await entry.save();

    res.json({ message: 'User removed from queue' });
  } catch (error) {
    res.status(500).json({ message: 'Server error' });
  }
};

exports.getWaitingUsers = async (req, res) => {
  try {
    const queue = await Queue.findById(req.params.id);
    if (!queue) {
      return res.status(404).json({ message: 'Queue not found' });
    }

    if (queue.createdBy.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Not authorized' });
    }

    const entries = await QueueEntry.find({
      queue: queue._id,
      status: { $in: ['waiting', 'serving'] },
    })
      .populate('user', 'name email')
      .sort({ joinedAt: 1 });

    res.json(entries);
  } catch (error) {
    res.status(500).json({ message: 'Server error' });
  }
};

const settleClosedQueueEntries = async (userId) => {
  const activeEntries = await QueueEntry.find({
    user: userId,
    status: { $in: ['waiting', 'serving'] },
  }).populate('queue');

  const active = [];
  const staleServingIds = [];
  const staleWaitingIds = [];

  for (const entry of activeEntries) {
    if (!entry.queue || entry.queue.status === 'closed') {
      if (entry.queue) {
        if (entry.status === 'serving') {
          staleServingIds.push(entry._id);
        } else {
          staleWaitingIds.push(entry._id);
        }
      }
    } else {
      active.push(entry);
    }
  }

  const now = new Date();
  if (staleServingIds.length > 0) {
    await QueueEntry.updateMany(
      { _id: { $in: staleServingIds } },
      { $set: { status: 'completed', servedAt: now } }
    );
  }
  if (staleWaitingIds.length > 0) {
    await QueueEntry.updateMany(
      { _id: { $in: staleWaitingIds } },
      { $set: { status: 'closed', servedAt: now } }
    );
  }

  return active;
};

exports.getMyQueues = async (req, res) => {
  try {
    const activeEntries = await settleClosedQueueEntries(req.user._id);

    const result = await Promise.all(
      activeEntries.map(async (entry) => {
        const [{ waitingCount, currentlyServing }, peopleAhead] = await Promise.all([
          getQueueStats(entry.queue._id),
          entry.status === 'waiting'
            ? QueueEntry.countDocuments({
              queue: entry.queue._id,
              status: 'waiting',
              joinedAt: { $lt: entry.joinedAt },
            })
            : Promise.resolve(0),
        ]);
        return {
          entry,
          queue: entry.queue,
          peopleAhead,
          waitingCount,
          currentlyServing,
        };
      })
    );

    res.json(result);
  } catch (error) {
    res.status(500).json({ message: 'Server error' });
  }
};

exports.getHistory = async (req, res) => {
  try {
    await settleClosedQueueEntries(req.user._id);

    const entries = await QueueEntry.find({
      user: req.user._id,
      status: { $in: ['completed', 'cancelled', 'skipped', 'closed'] },
    })
      .populate('queue', 'name location status')
      .sort({ servedAt: -1, createdAt: -1 });

    res.json(entries);
  } catch (error) {
    res.status(500).json({ message: 'Server error' });
  }
};

exports.getAdminQueues = async (req, res) => {
  try {
    const queues = await Queue.find({ createdBy: req.user._id }).sort({ createdAt: -1 });
    const queuesWithCounts = await Promise.all(
      queues.map(async (queue) => {
        const stats = await getQueueStats(queue._id);
        return {
          ...queue.toObject(),
          ...stats,
        };
      })
    );
    res.json(queuesWithCounts);
  } catch (error) {
    res.status(500).json({ message: 'Server error' });
  }
};
