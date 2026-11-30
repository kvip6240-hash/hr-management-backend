const mongoose = require('mongoose');

/**
 * A comment on a daily update. HR/Super Admin comment on any update; the staff
 * member who owns the update can reply. `parentId` links a reply to a comment.
 */
const commentSchema = new mongoose.Schema(
  {
    author: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    authorName: {
      type: String,
      trim: true,
      default: ''
    },
    authorRole: {
      type: String,
      enum: ['HR', 'SUPER_ADMIN', 'STAFF'],
      required: true
    },
    text: {
      type: String,
      required: [true, 'Comment text is required'],
      trim: true,
      minlength: [1, 'Comment cannot be empty'],
      maxlength: [2000, 'Comment cannot exceed 2000 characters']
    },
    parentId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null
    },
    editedAt: {
      type: Date,
      default: null
    },
    isDeleted: {
      type: Boolean,
      default: false
    }
  },
  { timestamps: true }
);

const dailyUpdateSchema = new mongoose.Schema(
  {
    employee: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Employee',
      required: [true, 'Employee reference is required']
    },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User reference is required']
    },
    department: {
      type: String,
      required: [true, 'Department is required'],
      trim: true
    },
    date: {
      type: String,
      required: [true, 'Date is required'],
      trim: true,
      default: () => new Date().toISOString().split('T')[0]
    },
    title: {
      type: String,
      trim: true,
      maxlength: [200, 'Title cannot exceed 200 characters'],
      default: ''
    },
    updateText: {
      type: String,
      required: [true, 'Update text is required'],
      trim: true,
      minlength: [2, 'Update text must be at least 2 characters long'],
      maxlength: [2000, 'Update text cannot exceed 2000 characters']
    },
    tasksCompleted: {
      type: [String],
      default: []
    },
    blockers: {
      type: String,
      trim: true,
      default: ''
    },
    hoursWorked: {
      type: Number,
      min: [0, 'Hours worked cannot be negative'],
      max: [24, 'Hours worked cannot exceed 24'],
      default: null
    },
    // HR review state, shown on both the HR and Staff dashboards
    reviewStatus: {
      type: String,
      enum: {
        values: ['PENDING', 'REVIEWED'],
        message: '{VALUE} is not a valid review status (PENDING, REVIEWED)'
      },
      default: 'PENDING'
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    reviewedByName: {
      type: String,
      trim: true,
      default: ''
    },
    reviewedAt: {
      type: Date,
      default: null
    },
    comments: {
      type: [commentSchema],
      default: []
    },
    // When the staff member last opened the HR feedback (drives "unread" badges)
    staffFeedbackSeenAt: {
      type: Date,
      default: null
    },
    // Last time HR reviewed or commented (newer than staffFeedbackSeenAt → unread)
    lastHrActivityAt: {
      type: Date,
      default: null
    },
    isDeleted: {
      type: Boolean,
      default: false
    }
  },
  {
    timestamps: true
  }
);

// Compound and single field indexes for efficient querying
dailyUpdateSchema.index({ employee: 1, date: -1 });
dailyUpdateSchema.index({ department: 1, date: -1 });
dailyUpdateSchema.index({ date: -1 });
dailyUpdateSchema.index({ isDeleted: 1 });
dailyUpdateSchema.index({ createdAt: -1 });
dailyUpdateSchema.index({ reviewStatus: 1, date: -1 });

const DailyUpdate = mongoose.model('DailyUpdate', dailyUpdateSchema);

module.exports = DailyUpdate;
