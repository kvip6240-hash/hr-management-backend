const mongoose = require('mongoose');
const DailyUpdate = require('../models/DailyUpdate');
const Employee = require('../models/Employee');
const { AppError } = require('../middleware/errorMiddleware');
const { exactMatchRegex, containsRegex } = require('../utils/escapeRegex');

/**
 * Format a daily update document into a clean, frontend-friendly object.
 * Perfectly compatible with Flutter HR Dashboard (DailyUpdate model: id, staffId, date, updateText)
 * and rich REST consumers (employee details, timestamps, department).
 */
const idOf = (value) => {
  if (!value) return null;
  if (typeof value === 'object' && value._id) return String(value._id);
  return String(value);
};

const isHrRole = (role) => role === 'HR' || role === 'SUPER_ADMIN';

const formatComment = (c) => ({
  id: String(c._id),
  _id: c._id,
  text: c.text,
  parentId: c.parentId ? String(c.parentId) : null,
  isReply: Boolean(c.parentId),
  author: {
    id: idOf(c.author),
    name: c.authorName || '',
    role: c.authorRole
  },
  authorName: c.authorName || '',
  authorRole: c.authorRole,
  isFromHR: isHrRole(c.authorRole),
  edited: Boolean(c.editedAt),
  editedAt: c.editedAt || null,
  createdAt: c.createdAt,
  updatedAt: c.updatedAt
});

/**
 * Review + comment fields shared by HR and Staff views.
 * `viewerRole` = 'STAFF' adds unread-feedback indicators for the staff dashboard.
 */
const formatFeedback = (obj, viewerRole) => {
  const visibleComments = (Array.isArray(obj.comments) ? obj.comments : [])
    .filter((c) => !c.isDeleted)
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  const comments = visibleComments.map(formatComment);
  const byParent = new Map();
  for (const c of comments) {
    if (c.parentId) {
      if (!byParent.has(c.parentId)) byParent.set(c.parentId, []);
      byParent.get(c.parentId).push(c);
    }
  }
  const commentThreads = comments
    .filter((c) => !c.parentId || !comments.some((p) => p.id === c.parentId))
    .map((c) => ({ ...c, replies: byParent.get(c.id) || [] }));

  const reviewStatus = obj.reviewStatus || 'PENDING';
  const result = {
    reviewStatus,
    isReviewed: reviewStatus === 'REVIEWED',
    reviewedAt: obj.reviewedAt || null,
    reviewedBy: obj.reviewedBy
      ? { id: idOf(obj.reviewedBy), name: obj.reviewedByName || '' }
      : null,
    review: {
      status: reviewStatus,
      isReviewed: reviewStatus === 'REVIEWED',
      reviewedAt: obj.reviewedAt || null,
      reviewedBy: obj.reviewedBy ? { id: idOf(obj.reviewedBy), name: obj.reviewedByName || '' } : null
    },
    comments,
    commentThreads,
    commentCount: comments.length,
    hrCommentCount: comments.filter((c) => c.isFromHR).length,
    lastHrActivityAt: obj.lastHrActivityAt || null
  };

  if (viewerRole === 'STAFF') {
    const seenAt = obj.staffFeedbackSeenAt ? new Date(obj.staffFeedbackSeenAt) : null;
    const isNewer = (d) => d && (!seenAt || new Date(d) > seenAt);
    result.unreadCommentCount = comments.filter((c) => c.isFromHR && isNewer(c.createdAt)).length;
    result.hasUnreadFeedback = Boolean(isNewer(obj.lastHrActivityAt));
    result.feedbackSeenAt = obj.staffFeedbackSeenAt || null;
  }
  return result;
};

const formatDailyUpdate = (doc, viewerRole = 'HR') => {
  if (!doc) return null;
  const obj = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };

  const emp = obj.employee && typeof obj.employee === 'object' && obj.employee._id ? obj.employee : null;
  const empId = emp ? String(emp._id) : (obj.employee ? String(obj.employee) : null);
  const employeeStringId = emp ? emp.employeeId : null;
  const firstName = emp ? emp.firstName || '' : '';
  const lastName = emp ? emp.lastName || '' : '';
  const fullName = emp
    ? (`${firstName} ${lastName}`.trim() || emp.name || '')
    : '';
  const department = obj.department || (emp ? emp.department : '');

  return {
    id: String(obj._id),
    _id: obj._id,
    staffId: empId, // Corresponds to Flutter staff.id in staff_profile_view
    employeeId: employeeStringId || empId,
    employeeName: fullName,
    department,
    title: obj.title || '',
    date: obj.date,
    updateText: obj.updateText,
    tasksCompleted: Array.isArray(obj.tasksCompleted) ? obj.tasksCompleted : [],
    blockers: obj.blockers || '',
    hoursWorked: obj.hoursWorked !== undefined ? obj.hoursWorked : null,
    employee: emp
      ? {
          id: String(emp._id),
          _id: emp._id,
          employeeId: emp.employeeId,
          name: fullName,
          firstName: emp.firstName,
          lastName: emp.lastName,
          email: emp.email,
          department: emp.department,
          designation: emp.designation,
          profileImage: emp.profileImage || null
        }
      : obj.employee,
    ...formatFeedback(obj, viewerRole),
    createdAt: obj.createdAt,
    updatedAt: obj.updatedAt
  };
};

const EMPLOYEE_FIELDS = 'firstName lastName employeeId email department designation profileImage user';

/**
 * Push a changed daily update to every open dashboard in real time:
 * the owning staff member (room user:<id>) and all HR/Super Admin sessions (room hr).
 */
const broadcastChange = (update, action, extra = {}) => {
  try {
    const socketService = require('./socketService');
    const staffUserId = idOf(update.user);
    socketService.emitDailyUpdateChange(staffUserId, {
      action,
      updateId: String(update._id),
      ...extra,
      hrView: formatDailyUpdate(update, 'HR'),
      staffView: formatDailyUpdate(update, 'STAFF')
    });
  } catch (_) {
    // Real-time delivery is best-effort; REST responses remain the source of truth.
  }
};

const userDisplayName = (user) => `${user.firstName || ''} ${user.lastName || ''}`.trim()
  || (user.role === 'SUPER_ADMIN' ? 'Super Admin' : user.role === 'HR' ? 'HR' : 'Staff');

class DailyUpdateService {
  /**
   * Helper to resolve the authenticated staff member's Employee record
   */
  async getEmployeeOrThrow(user) {
    let employee = await Employee.findOne({ user: user._id });
    if (!employee && user.email) {
      employee = await Employee.findOne({ email: user.email.toLowerCase().trim() });
      if (employee) {
        employee.user = user._id;
        await employee.save();
      }
    }
    if (!employee) {
      throw new AppError('No employee profile associated with this account. Please contact HR.', 404);
    }
    return employee;
  }

  /**
   * Staff: Submit a daily work update.
   * Resolves the employee identity strictly from the authenticated JWT user.
   */
  async submitDailyUpdate(user, updateData) {
    const employee = await this.getEmployeeOrThrow(user);

    // Normalize date (YYYY-MM-DD)
    let dateStr = new Date().toISOString().split('T')[0];
    if (updateData.date && typeof updateData.date === 'string' && updateData.date.trim()) {
      const raw = updateData.date.trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
        dateStr = raw;
      } else {
        const parsed = new Date(raw);
        if (!isNaN(parsed.getTime())) {
          dateStr = parsed.toISOString().split('T')[0];
        }
      }
    }

    // Support updateText or fallback aliases
    const text = (updateData.updateText || updateData.workUpdate || updateData.text || updateData.description || '').trim();
    if (!text) {
      throw new AppError('Update text is required', 422);
    }

    const dailyUpdate = new DailyUpdate({
      employee: employee._id,
      user: user._id,
      department: employee.department || 'General',
      title: typeof updateData.title === 'string' ? updateData.title.trim() : '',
      date: dateStr,
      updateText: text,
      tasksCompleted: Array.isArray(updateData.tasksCompleted)
        ? updateData.tasksCompleted.filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim())
        : [],
      blockers: typeof updateData.blockers === 'string' ? updateData.blockers.trim() : '',
      hoursWorked: updateData.hoursWorked !== undefined && updateData.hoursWorked !== null && updateData.hoursWorked !== ''
        ? parseFloat(updateData.hoursWorked)
        : null
    });

    await dailyUpdate.save();

    await dailyUpdate.populate('employee', 'firstName lastName employeeId email department designation profileImage');

    broadcastChange(dailyUpdate, 'created');
    return formatDailyUpdate(dailyUpdate, 'STAFF');
  }

  /**
   * Staff: Retrieve authenticated staff's own daily updates with pagination and date filter.
   */
  async getStaffDailyUpdates(user, query = {}) {
    const employee = await this.getEmployeeOrThrow(user);

    const page = Math.max(1, parseInt(query.page, 10) || 1);
    const limit = Math.max(1, Math.min(100, parseInt(query.limit, 10) || 20));
    const skip = (page - 1) * limit;

    const filter = {
      employee: employee._id,
      isDeleted: false
    };

    const reviewStatus = typeof query.reviewStatus === 'string' ? query.reviewStatus.trim().toUpperCase() : '';
    if (reviewStatus === 'PENDING' || reviewStatus === 'REVIEWED') {
      filter.reviewStatus = reviewStatus === 'PENDING' ? { $ne: 'REVIEWED' } : 'REVIEWED';
    }

    if (query.date && typeof query.date === 'string' && query.date.trim()) {
      filter.date = query.date.trim().split('T')[0];
    } else if (query.startDate && query.endDate) {
      filter.date = {
        $gte: query.startDate.trim().split('T')[0],
        $lte: query.endDate.trim().split('T')[0]
      };
    } else if (query.startDate) {
      filter.date = { $gte: query.startDate.trim().split('T')[0] };
    } else if (query.endDate) {
      filter.date = { $lte: query.endDate.trim().split('T')[0] };
    }

    const [items, total] = await Promise.all([
      DailyUpdate.find(filter)
        .populate('employee', 'firstName lastName employeeId email department designation profileImage')
        .sort({ date: -1, createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      DailyUpdate.countDocuments(filter)
    ]);

    const totalPages = Math.ceil(total / limit) || 1;

    return {
      updates: items.map((item) => formatDailyUpdate(item, 'STAFF')),
      pagination: {
        page,
        limit,
        total,
        totalPages
      }
    };
  }

  /**
   * Staff: Retrieve single daily update by ID (only if owned by staff).
   */
  async getStaffDailyUpdateById(user, id) {
    const employee = await this.getEmployeeOrThrow(user);

    const update = await DailyUpdate.findOne({ _id: id, isDeleted: false })
      .populate('employee', 'firstName lastName employeeId email department designation profileImage');

    if (!update) {
      throw new AppError('Daily update not found', 404);
    }

    const updateEmpId = update.employee && update.employee._id ? String(update.employee._id) : String(update.employee);
    if (updateEmpId !== String(employee._id)) {
      throw new AppError('Forbidden: You can only view your own daily work updates', 403);
    }

    return formatDailyUpdate(update, 'STAFF');
  }

  /**
   * HR / Super Admin: Retrieve company-wide daily work updates with filters & pagination.
   */
  async getHRDailyUpdates(query = {}) {
    const page = Math.max(1, parseInt(query.page, 10) || 1);
    const limit = Math.max(1, Math.min(100, parseInt(query.limit, 10) || 20));
    const skip = (page - 1) * limit;

    const filter = { isDeleted: false };

    // Filter by employee (Mongo ID, string employeeId e.g. EMP1001, or staffId)
    const empIdentifier = (query.employeeId || query.employee || query.staffId || '').toString().trim();
    if (empIdentifier) {
      if (mongoose.Types.ObjectId.isValid(empIdentifier)) {
        filter.employee = new mongoose.Types.ObjectId(empIdentifier);
      } else {
        const emp = await Employee.findOne({ employeeId: empIdentifier.toUpperCase() });
        if (emp) {
          filter.employee = emp._id;
        } else {
          // No such employee exists, return empty result cleanly
          return {
            updates: [],
            pagination: { page, limit, total: 0, totalPages: 1 }
          };
        }
      }
    }

    // Filter by department
    if (query.department && query.department.trim()) {
      filter.department = exactMatchRegex(query.department);
    }

    // Filter by review status (?reviewStatus=PENDING|REVIEWED)
    const reviewStatus = typeof query.reviewStatus === 'string' ? query.reviewStatus.trim().toUpperCase() : '';
    if (reviewStatus === 'PENDING') {
      filter.reviewStatus = { $ne: 'REVIEWED' };
    } else if (reviewStatus === 'REVIEWED') {
      filter.reviewStatus = 'REVIEWED';
    }

    // Filter by date or date range
    if (query.date && typeof query.date === 'string' && query.date.trim()) {
      filter.date = query.date.trim().split('T')[0];
    } else if (query.startDate && query.endDate) {
      filter.date = {
        $gte: query.startDate.trim().split('T')[0],
        $lte: query.endDate.trim().split('T')[0]
      };
    } else if (query.startDate) {
      filter.date = { $gte: query.startDate.trim().split('T')[0] };
    } else if (query.endDate) {
      filter.date = { $lte: query.endDate.trim().split('T')[0] };
    }

    // Search text within updateText or employee name
    if (query.search && query.search.trim()) {
      const searchRegex = containsRegex(query.search);
      const matchedEmployees = await Employee.find({
        $or: [
          { firstName: searchRegex },
          { lastName: searchRegex },
          { employeeId: searchRegex }
        ]
      }).select('_id');

      const matchedEmpIds = matchedEmployees.map((e) => e._id);
      filter.$or = [
        { updateText: searchRegex },
        { department: searchRegex },
        { employee: { $in: matchedEmpIds } }
      ];
    }

    const [items, total] = await Promise.all([
      DailyUpdate.find(filter)
        .populate('employee', 'firstName lastName employeeId email department designation profileImage')
        .sort({ date: -1, createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      DailyUpdate.countDocuments(filter)
    ]);

    const totalPages = Math.ceil(total / limit) || 1;

    return {
      updates: items.map((item) => formatDailyUpdate(item, 'HR')),
      pagination: {
        page,
        limit,
        total,
        totalPages
      }
    };
  }

  /**
   * HR / Super Admin: Retrieve single daily update by ID.
   */
  async getHRDailyUpdateById(id) {
    if (!mongoose.Types.ObjectId.isValid(id)) {
      throw new AppError('Invalid daily update ID format', 400);
    }

    const update = await DailyUpdate.findOne({ _id: id, isDeleted: false })
      .populate('employee', 'firstName lastName employeeId email department designation profileImage');

    if (!update) {
      throw new AppError('Daily update not found', 404);
    }

    return formatDailyUpdate(update, 'HR');
  }

  /**
   * HR / Super Admin: Retrieve updates for a specific employee.
   */
  async getEmployeeDailyUpdates(employeeIdentifier, query = {}) {
    let employee;
    if (mongoose.Types.ObjectId.isValid(employeeIdentifier)) {
      employee = await Employee.findById(employeeIdentifier);
    }
    if (!employee) {
      employee = await Employee.findOne({ employeeId: employeeIdentifier.toUpperCase().trim() });
    }
    if (!employee) {
      throw new AppError('Employee not found', 404);
    }

    return await this.getHRDailyUpdates({ ...query, employeeId: employee._id.toString() });
  }

  // ---------------------------------------------------------------------------
  // Review status & comments (shared between HR Dashboard and Staff Dashboard)
  // ---------------------------------------------------------------------------

  /**
   * Load a daily update the given user may access:
   * HR / Super Admin → any update; STAFF → only their own.
   */
  async loadAccessibleUpdate(user, id) {
    if (!mongoose.Types.ObjectId.isValid(String(id))) {
      throw new AppError('Invalid daily update ID format', 400);
    }
    const update = await DailyUpdate.findOne({ _id: id, isDeleted: false })
      .populate('employee', EMPLOYEE_FIELDS);
    if (!update) {
      throw new AppError('Daily update not found', 404);
    }
    if (!isHrRole(user.role)) {
      const employee = await this.getEmployeeOrThrow(user);
      if (idOf(update.employee) !== String(employee._id)) {
        throw new AppError('Forbidden: You can only access your own daily work updates', 403);
      }
    }
    return update;
  }

  /**
   * HR: mark a daily update as REVIEWED (or back to PENDING), optionally with a comment.
   */
  async setReviewStatus(user, id, { status = 'REVIEWED', comment } = {}) {
    const normalized = String(status || 'REVIEWED').trim().toUpperCase();
    if (!['REVIEWED', 'PENDING'].includes(normalized)) {
      throw new AppError('Review status must be REVIEWED or PENDING', 400);
    }
    const update = await this.loadAccessibleUpdate(user, id);
    const now = new Date();

    if (normalized === 'REVIEWED') {
      update.reviewStatus = 'REVIEWED';
      update.reviewedBy = user._id;
      update.reviewedByName = userDisplayName(user);
      update.reviewedAt = now;
    } else {
      update.reviewStatus = 'PENDING';
      update.reviewedBy = null;
      update.reviewedByName = '';
      update.reviewedAt = null;
    }

    let addedComment = null;
    const commentText = typeof comment === 'string' ? comment.trim() : '';
    if (commentText) {
      update.comments.push({
        author: user._id,
        authorName: userDisplayName(user),
        authorRole: user.role,
        text: commentText
      });
      addedComment = update.comments[update.comments.length - 1];
    }
    update.lastHrActivityAt = now;

    await update.save();
    broadcastChange(update, normalized === 'REVIEWED' ? 'reviewed' : 'review_reopened',
      addedComment ? { commentId: String(addedComment._id) } : {});
    return formatDailyUpdate(update, 'HR');
  }

  /**
   * Add a comment (HR / Super Admin) or a reply (HR, or the staff owner) to a daily update.
   */
  async addComment(user, id, { text, parentId } = {}) {
    const commentText = typeof text === 'string' ? text.trim() : '';
    if (!commentText) {
      throw new AppError('Comment text is required', 422);
    }
    const update = await this.loadAccessibleUpdate(user, id);

    let parent = null;
    if (parentId) {
      parent = update.comments.id(String(parentId));
      if (!parent || parent.isDeleted) {
        throw new AppError('The comment you are replying to was not found', 404);
      }
    }
    // Staff may only reply inside an HR conversation, not start their own threads
    if (!isHrRole(user.role) && !parent) {
      const hasHrComment = update.comments.some((c) => !c.isDeleted && isHrRole(c.authorRole));
      if (!hasHrComment) {
        throw new AppError('You can reply once HR has commented on this update', 400);
      }
    }

    update.comments.push({
      author: user._id,
      authorName: userDisplayName(user),
      authorRole: user.role,
      text: commentText,
      // Keep threads one level deep: a reply to a reply attaches to the root comment
      parentId: parent ? (parent.parentId || parent._id) : null
    });
    const created = update.comments[update.comments.length - 1];
    if (isHrRole(user.role)) {
      update.lastHrActivityAt = new Date();
    } else {
      // The staff member is clearly looking at the feedback when replying
      update.staffFeedbackSeenAt = new Date();
    }

    await update.save();
    broadcastChange(update, 'comment_added', { commentId: String(created._id) });
    return {
      comment: formatComment(created.toObject()),
      update: formatDailyUpdate(update, isHrRole(user.role) ? 'HR' : 'STAFF')
    };
  }

  /**
   * Edit a comment (author only).
   */
  async editComment(user, id, commentId, { text } = {}) {
    const commentText = typeof text === 'string' ? text.trim() : '';
    if (!commentText) {
      throw new AppError('Comment text is required', 422);
    }
    const update = await this.loadAccessibleUpdate(user, id);
    const comment = update.comments.id(String(commentId));
    if (!comment || comment.isDeleted) {
      throw new AppError('Comment not found', 404);
    }
    if (String(comment.author) !== String(user._id)) {
      throw new AppError('You can only edit your own comments', 403);
    }
    comment.text = commentText;
    comment.editedAt = new Date();
    if (isHrRole(user.role)) update.lastHrActivityAt = new Date();

    await update.save();
    broadcastChange(update, 'comment_updated', { commentId: String(comment._id) });
    return {
      comment: formatComment(comment.toObject()),
      update: formatDailyUpdate(update, isHrRole(user.role) ? 'HR' : 'STAFF')
    };
  }

  /**
   * Delete a comment: the author, or any HR / Super Admin (moderation).
   * Soft delete; replies to a deleted comment are hidden with it.
   */
  async deleteComment(user, id, commentId) {
    const update = await this.loadAccessibleUpdate(user, id);
    const comment = update.comments.id(String(commentId));
    if (!comment || comment.isDeleted) {
      throw new AppError('Comment not found', 404);
    }
    if (String(comment.author) !== String(user._id) && !isHrRole(user.role)) {
      throw new AppError('You can only delete your own comments', 403);
    }
    comment.isDeleted = true;
    for (const reply of update.comments) {
      if (reply.parentId && String(reply.parentId) === String(comment._id)) reply.isDeleted = true;
    }

    await update.save();
    broadcastChange(update, 'comment_deleted', { commentId: String(comment._id) });
    return formatDailyUpdate(update, isHrRole(user.role) ? 'HR' : 'STAFF');
  }

  /**
   * Comments of a single update (flat list + threaded view).
   */
  async getComments(user, id) {
    const update = await this.loadAccessibleUpdate(user, id);
    const view = formatDailyUpdate(update, isHrRole(user.role) ? 'HR' : 'STAFF');
    return {
      updateId: view.id,
      reviewStatus: view.reviewStatus,
      review: view.review,
      comments: view.comments,
      commentThreads: view.commentThreads,
      commentCount: view.commentCount
    };
  }

  /**
   * Staff: mark HR feedback on an update as seen (clears unread badges).
   */
  async markFeedbackSeen(user, id) {
    const update = await this.loadAccessibleUpdate(user, id);
    update.staffFeedbackSeenAt = new Date();
    await update.save();
    broadcastChange(update, 'feedback_seen');
    return formatDailyUpdate(update, 'STAFF');
  }

  /**
   * Staff: dashboard counters for review status and unread HR feedback.
   */
  async getStaffFeedbackSummary(user) {
    const employee = await this.getEmployeeOrThrow(user);
    const base = { employee: employee._id, isDeleted: false };
    const [total, reviewed, unreadUpdates] = await Promise.all([
      DailyUpdate.countDocuments(base),
      DailyUpdate.countDocuments({ ...base, reviewStatus: 'REVIEWED' }),
      DailyUpdate.countDocuments({
        ...base,
        lastHrActivityAt: { $ne: null },
        $or: [
          { staffFeedbackSeenAt: null },
          { $expr: { $gt: ['$lastHrActivityAt', '$staffFeedbackSeenAt'] } }
        ]
      })
    ]);
    return {
      totalUpdates: total,
      reviewed,
      pendingReview: total - reviewed,
      unreadFeedback: unreadUpdates
    };
  }

  /**
   * HR / Super Admin: Bulk delete selected daily work updates permanently.
   * Targets only the DailyUpdate collection and the intended IDs.
   * Does not touch employees, attendance, tasks, leaves, or other collections.
   */
  async bulkDeleteDailyUpdates(ids) {
    if (!Array.isArray(ids) || ids.length === 0) {
      throw new AppError('Please provide an array of update IDs to delete', 400);
    }

    const validIds = [...new Set(ids)]
      .map((id) => (id ? String(id).trim() : ''))
      .filter((id) => mongoose.Types.ObjectId.isValid(id))
      .map((id) => new mongoose.Types.ObjectId(id));

    if (validIds.length === 0) {
      throw new AppError('No valid daily update IDs provided for deletion', 400);
    }

    // Permanent hard deletion from DailyUpdate collection only
    const result = await DailyUpdate.deleteMany({ _id: { $in: validIds } });

    return {
      deletedCount: result.deletedCount,
      requestedCount: ids.length,
      validCount: validIds.length
    };
  }

  /**
   * HR / Super Admin: Permanently clear all daily work updates.
   * Targets only the DailyUpdate collection.
   * Does not touch employees, attendance, tasks, leaves, or other collections.
   */
  async clearAllDailyUpdates() {
    // Permanent hard deletion of all daily work updates
    const result = await DailyUpdate.deleteMany({});

    return {
      deletedCount: result.deletedCount
    };
  }
}

module.exports = new DailyUpdateService();
