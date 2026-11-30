const dailyUpdateService = require('../services/dailyUpdateService');
const { sendSuccess } = require('../utils/response');

class DailyUpdateController {
  /**
   * STAFF: Submit daily work update
   * POST /api/staff/daily-updates
   */
  async submitDailyUpdate(req, res, next) {
    try {
      const update = await dailyUpdateService.submitDailyUpdate(req.user, req.body);
      return sendSuccess(res, 'Daily work update submitted successfully', update, 201);
    } catch (err) {
      next(err);
    }
  }

  /**
   * STAFF: Get own daily updates
   * GET /api/staff/daily-updates
   */
  async getStaffDailyUpdates(req, res, next) {
    try {
      const { updates, pagination } = await dailyUpdateService.getStaffDailyUpdates(req.user, req.query);
      return sendSuccess(res, 'Daily work updates fetched successfully', updates, 200, pagination);
    } catch (err) {
      next(err);
    }
  }

  /**
   * STAFF: Get single own daily update by ID
   * GET /api/staff/daily-updates/:id
   */
  async getStaffDailyUpdateById(req, res, next) {
    try {
      const update = await dailyUpdateService.getStaffDailyUpdateById(req.user, req.params.id);
      return sendSuccess(res, 'Daily work update fetched successfully', update);
    } catch (err) {
      next(err);
    }
  }

  /**
   * HR / Super Admin: Get company-wide daily work updates with filters & pagination
   * GET /api/hr/daily-updates
   */
  async getHRDailyUpdates(req, res, next) {
    try {
      const { updates, pagination } = await dailyUpdateService.getHRDailyUpdates(req.query);
      return sendSuccess(res, 'Daily work updates retrieved successfully', updates, 200, pagination);
    } catch (err) {
      next(err);
    }
  }

  /**
   * HR / Super Admin: Get single daily work update by ID
   * GET /api/hr/daily-updates/:id
   */
  async getHRDailyUpdateById(req, res, next) {
    try {
      const update = await dailyUpdateService.getHRDailyUpdateById(req.params.id);
      return sendSuccess(res, 'Daily work update retrieved successfully', update);
    } catch (err) {
      next(err);
    }
  }

  /**
   * HR / Super Admin: Get all daily work updates for a specific employee
   * GET /api/hr/employees/:id/daily-updates
   */
  async getEmployeeDailyUpdates(req, res, next) {
    try {
      const { updates, pagination } = await dailyUpdateService.getEmployeeDailyUpdates(req.params.id, req.query);
      return sendSuccess(res, 'Employee daily work updates retrieved successfully', updates, 200, pagination);
    } catch (err) {
      next(err);
    }
  }

  /**
   * HR: Mark as Reviewed / reopen
   * PATCH /api/hr/daily-updates/:id/review        { status?: 'REVIEWED' | 'PENDING', comment? }
   * POST  /api/hr/daily-updates/:id/mark-reviewed { comment? }
   */
  async setReviewStatus(req, res, next) {
    try {
      const status = req.path.endsWith('/mark-reviewed') ? 'REVIEWED' : (req.body && req.body.status) || 'REVIEWED';
      const update = await dailyUpdateService.setReviewStatus(req.user, req.params.id, {
        status,
        comment: req.body && req.body.comment
      });
      const message = update.isReviewed ? 'Daily update marked as reviewed' : 'Daily update marked as pending review';
      return sendSuccess(res, message, update);
    } catch (err) {
      next(err);
    }
  }

  /**
   * HR or Staff: list comments of an update
   * GET /api/hr/daily-updates/:id/comments, GET /api/staff/daily-updates/:id/comments
   */
  async getComments(req, res, next) {
    try {
      const data = await dailyUpdateService.getComments(req.user, req.params.id);
      return sendSuccess(res, 'Comments retrieved successfully', data);
    } catch (err) {
      next(err);
    }
  }

  /**
   * HR comment / reply, or staff reply
   * POST /api/hr/daily-updates/:id/comments    { text, parentId? }
   * POST /api/staff/daily-updates/:id/comments { text, parentId? }
   */
  async addComment(req, res, next) {
    try {
      const data = await dailyUpdateService.addComment(req.user, req.params.id, {
        text: req.body.text || req.body.comment || req.body.message,
        parentId: req.body.parentId || req.body.replyTo || null
      });
      return sendSuccess(res, data.comment.isReply ? 'Reply added successfully' : 'Comment added successfully', data, 201);
    } catch (err) {
      next(err);
    }
  }

  /**
   * Edit own comment
   * PUT /api/{hr|staff}/daily-updates/:id/comments/:commentId { text }
   */
  async editComment(req, res, next) {
    try {
      const data = await dailyUpdateService.editComment(req.user, req.params.id, req.params.commentId, {
        text: req.body.text || req.body.comment || req.body.message
      });
      return sendSuccess(res, 'Comment updated successfully', data);
    } catch (err) {
      next(err);
    }
  }

  /**
   * Delete comment (author, or HR/Super Admin)
   * DELETE /api/{hr|staff}/daily-updates/:id/comments/:commentId
   */
  async deleteComment(req, res, next) {
    try {
      const update = await dailyUpdateService.deleteComment(req.user, req.params.id, req.params.commentId);
      return sendSuccess(res, 'Comment deleted successfully', update);
    } catch (err) {
      next(err);
    }
  }

  /**
   * STAFF: mark HR feedback on an update as seen
   * POST /api/staff/daily-updates/:id/feedback/seen
   */
  async markFeedbackSeen(req, res, next) {
    try {
      const update = await dailyUpdateService.markFeedbackSeen(req.user, req.params.id);
      return sendSuccess(res, 'Feedback marked as seen', update);
    } catch (err) {
      next(err);
    }
  }

  /**
   * STAFF: review/feedback counters for the dashboard
   * GET /api/staff/daily-updates/feedback/summary
   */
  async getStaffFeedbackSummary(req, res, next) {
    try {
      const summary = await dailyUpdateService.getStaffFeedbackSummary(req.user);
      return sendSuccess(res, 'Daily update feedback summary retrieved successfully', summary);
    } catch (err) {
      next(err);
    }
  }

  /**
   * HR / Super Admin: Bulk delete selected daily work updates permanently
   * DELETE /api/hr/daily-updates
   * POST /api/hr/daily-updates/bulk-delete
   */
  async bulkDeleteDailyUpdates(req, res, next) {
    try {
      if (req.body && req.body.all === true) {
        const result = await dailyUpdateService.clearAllDailyUpdates();
        return sendSuccess(res, `Successfully cleared all ${result.deletedCount} daily work updates`, result, 200);
      }
      const ids = req.body && req.body.ids;
      const result = await dailyUpdateService.bulkDeleteDailyUpdates(ids);
      return sendSuccess(res, `Successfully deleted ${result.deletedCount} daily work update(s)`, result, 200);
    } catch (err) {
      next(err);
    }
  }

  /**
   * HR / Super Admin: Permanently clear all daily work updates
   * DELETE /api/hr/daily-updates/all
   * POST /api/hr/daily-updates/clear-all
   */
  async clearAllDailyUpdates(req, res, next) {
    try {
      const result = await dailyUpdateService.clearAllDailyUpdates();
      return sendSuccess(res, `Successfully cleared all ${result.deletedCount} daily work updates`, result, 200);
    } catch (err) {
      next(err);
    }
  }
}

module.exports = new DailyUpdateController();
