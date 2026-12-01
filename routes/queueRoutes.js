const express = require('express');
const router = express.Router();
const {
  createQueue,
  getQueues,
  getQueueById,
  updateQueue,
  deleteQueue,
  joinQueue,
  leaveQueue,
  getQueueStatus,
  callNext,
  removeUser,
  getWaitingUsers,
  getMyQueues,
  getHistory,
  getAdminQueues,
} = require('../controllers/queueController');
const { protect } = require('../middleware/authMiddleware');
const { admin } = require('../middleware/adminMiddleware');

router.get('/my', protect, getMyQueues);
router.get('/history', protect, getHistory);
router.get('/admin/my-queues', protect, admin, getAdminQueues);

router.get('/', getQueues);
router.get('/:id', getQueueById);

router.post('/', protect, admin, createQueue);
router.put('/:id', protect, admin, updateQueue);
router.delete('/:id', protect, admin, deleteQueue);

router.post('/:id/join', protect, joinQueue);
router.post('/:id/leave', protect, leaveQueue);
router.get('/:id/status', protect, getQueueStatus);

router.post('/:id/next', protect, admin, callNext);
router.post('/:id/remove', protect, admin, removeUser);
router.get('/:id/users', protect, admin, getWaitingUsers);

module.exports = router;
