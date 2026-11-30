/**
 * Daily update review status & HR comment sync (HR Dashboard ⇄ Staff Dashboard).
 *
 * Verifies REST endpoints and the real-time Socket.IO `daily_update_updated` event.
 */
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'dedicated-review-sync-test-secret-at-least-32-characters';
process.env.JWT_REFRESH_SECRET = 'dedicated-review-sync-refresh-test-secret-at-least-32';

const assert = require('assert');
const mongoose = require('mongoose');
const { io: ioClient } = require('socket.io-client');
const { server } = require('../server');
const { connectTestDatabase } = require('./testDatabase');
const User = require('../models/User');
const Employee = require('../models/Employee');
const { generateAccessToken } = require('../utils/jwt');

let base;
let passed = 0;
const ok = (cond, msg) => {
  assert(cond, msg);
  passed += 1;
  console.log(`  [PASS] ${msg}`);
};

const api = async (method, url, token, body) => {
  const headers = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${base}${url}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json() };
};

const connectSocket = (token) => new Promise((resolve, reject) => {
  const socket = ioClient(base, { auth: { token }, transports: ['websocket'], forceNew: true });
  socket.on('connect', () => resolve(socket));
  socket.on('connect_error', reject);
});

/** Wait for the next daily_update_updated event matching `action`. */
const nextEvent = (socket, action, timeoutMs = 3000) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => {
    socket.off('daily_update_updated', handler);
    reject(new Error(`Timed out waiting for daily_update_updated:${action}`));
  }, timeoutMs);
  function handler(evt) {
    if (evt.action === action) {
      clearTimeout(timer);
      socket.off('daily_update_updated', handler);
      resolve(evt);
    }
  }
  socket.on('daily_update_updated', handler);
});

const makeStaff = async (n) => {
  const email = `review.staff${n}@example.com`;
  const user = await User.create({ firstName: `Staff${n}`, lastName: 'Member', email, password: 'Password123', role: 'STAFF' });
  const employee = await Employee.create({
    user: user._id, employeeId: `EMP_REV_${n}`, firstName: `Staff${n}`, lastName: 'Member', email,
    department: 'Tech', designation: 'Engineer', status: 'ACTIVE'
  });
  return { user, employee, token: generateAccessToken(user) };
};

async function run() {
  await connectTestDatabase();
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;

  const hrUser = await User.create({ firstName: 'Priya', lastName: 'HR', email: 'review.hr@example.com', password: 'Password123', role: 'HR' });
  const hrToken = generateAccessToken(hrUser);
  const staff = await makeStaff(1);
  const other = await makeStaff(2);

  const hrSocket = await connectSocket(hrToken);
  const staffSocket = await connectSocket(staff.token);

  console.log('\n--- Staff submits an update ---');
  const createdEvt = nextEvent(hrSocket, 'created');
  const submit = await api('POST', '/api/staff/daily-updates', staff.token, {
    updateText: 'Finished the payroll export API', tasksCompleted: ['Export API'], date: '2026-11-30'
  });
  ok(submit.status === 201 && submit.body.data.reviewStatus === 'PENDING', 'New update starts as PENDING review');
  const updateId = submit.body.data.id;
  const evtCreated = await createdEvt;
  ok(evtCreated.updateId === updateId, 'HR dashboard receives the new update in real time');

  const pendingList = await api('GET', '/api/hr/daily-updates?reviewStatus=PENDING', hrToken);
  ok(pendingList.status === 200 && pendingList.body.data.length === 1, 'HR can filter updates by reviewStatus=PENDING');

  console.log('\n--- HR clicks "Mark as Reviewed" ---');
  const reviewedEvt = nextEvent(staffSocket, 'reviewed');
  const review = await api('PATCH', `/api/hr/daily-updates/${updateId}/review`, hrToken, { status: 'REVIEWED', comment: 'Great work, thanks!' });
  ok(review.status === 200 && review.body.data.isReviewed === true, 'HR marks the update as REVIEWED');
  ok(review.body.data.reviewedBy && review.body.data.reviewedBy.name === 'Priya HR', 'Reviewer name is recorded');
  const evtReviewed = await reviewedEvt;
  ok(evtReviewed.update.reviewStatus === 'REVIEWED' && evtReviewed.update.hasUnreadFeedback === true,
    'Staff dashboard receives the REVIEWED status live, flagged unread');

  const staffView = await api('GET', `/api/staff/daily-updates/${updateId}`, staff.token);
  ok(staffView.body.data.reviewStatus === 'REVIEWED' && staffView.body.data.comments[0].text === 'Great work, thanks!',
    'Staff GET shows REVIEWED status and the HR review comment');
  ok(staffView.body.data.unreadCommentCount === 1, 'Staff sees 1 unread HR comment');
  const staffList = await api('GET', '/api/staff/daily-updates', staff.token);
  ok(staffList.body.data[0].isReviewed === true, 'Staff list shows the review status');
  const summary1 = await api('GET', '/api/staff/daily-updates/feedback/summary', staff.token);
  ok(summary1.body.data.reviewed === 1 && summary1.body.data.unreadFeedback === 1, 'Staff summary: 1 reviewed, 1 unread');

  console.log('\n--- HR comments, staff replies ---');
  const commentEvt = nextEvent(staffSocket, 'comment_added');
  const hrComment = await api('POST', `/api/hr/daily-updates/${updateId}/comments`, hrToken, { text: 'Please add unit tests too.' });
  ok(hrComment.status === 201 && hrComment.body.data.comment.isFromHR === true, 'HR adds a comment');
  const evtComment = await commentEvt;
  ok(evtComment.commentId === hrComment.body.data.comment.id && evtComment.update.commentCount === 2,
    'Staff dashboard receives the HR comment live');

  const replyEvt = nextEvent(hrSocket, 'comment_added');
  const reply = await api('POST', `/api/staff/daily-updates/${updateId}/comments`, staff.token,
    { text: 'Sure, adding them today.', parentId: hrComment.body.data.comment.id });
  ok(reply.status === 201 && reply.body.data.comment.isReply === true, 'Staff replies to the HR comment');
  const evtReply = await replyEvt;
  ok(evtReply.update.commentThreads.find((t) => t.id === hrComment.body.data.comment.id).replies.length === 1,
    'HR dashboard receives the staff reply live, nested under the HR comment');

  const hrReply = await api('POST', `/api/hr/daily-updates/${updateId}/comments`, hrToken,
    { text: 'Thanks!', parentId: reply.body.data.comment.id });
  ok(hrReply.status === 201 && hrReply.body.data.comment.parentId === hrComment.body.data.comment.id,
    'HR reply to a reply stays in the same thread');

  const comments = await api('GET', `/api/staff/daily-updates/${updateId}/comments`, staff.token);
  ok(comments.status === 200 && comments.body.data.commentCount === 4, 'Staff comments endpoint returns all 4 comments');

  console.log('\n--- Unread / seen ---');
  const seen = await api('POST', `/api/staff/daily-updates/${updateId}/feedback/seen`, staff.token);
  ok(seen.status === 200 && seen.body.data.hasUnreadFeedback === false && seen.body.data.unreadCommentCount === 0,
    'Staff marks feedback as seen');
  const summary2 = await api('GET', '/api/staff/daily-updates/feedback/summary', staff.token);
  ok(summary2.body.data.unreadFeedback === 0, 'Summary unread count drops to 0');

  console.log('\n--- Edit / delete permissions ---');
  const staffEditsHr = await api('PUT', `/api/staff/daily-updates/${updateId}/comments/${hrComment.body.data.comment.id}`, staff.token, { text: 'hacked' });
  ok(staffEditsHr.status === 403, 'Staff cannot edit an HR comment');
  const hrEdit = await api('PUT', `/api/hr/daily-updates/${updateId}/comments/${hrComment.body.data.comment.id}`, hrToken, { text: 'Please add unit tests and docs.' });
  ok(hrEdit.status === 200 && hrEdit.body.data.comment.edited === true, 'HR edits own comment');
  const delEvt = nextEvent(staffSocket, 'comment_deleted');
  const hrDelete = await api('DELETE', `/api/hr/daily-updates/${updateId}/comments/${hrComment.body.data.comment.id}`, hrToken);
  ok(hrDelete.status === 200 && hrDelete.body.data.commentCount === 1, 'Deleting an HR comment also hides its replies');
  await delEvt;
  ok(true, 'Staff dashboard receives the deletion live');

  console.log('\n--- Access control & validation ---');
  const otherUpdate = await api('POST', '/api/staff/daily-updates', other.token, { updateText: 'Other staff update' });
  const otherId = otherUpdate.body.data.id;
  const crossComment = await api('POST', `/api/staff/daily-updates/${otherId}/comments`, staff.token, { text: 'hi' });
  ok(crossComment.status === 403, "Staff cannot comment on another staff member's update");
  const noThread = await api('POST', `/api/staff/daily-updates/${otherId}/comments`, other.token, { text: 'first!' });
  ok(noThread.status === 400, 'Staff cannot start a thread before HR has commented');
  const staffReview = await api('PATCH', `/api/hr/daily-updates/${updateId}/review`, staff.token, { status: 'REVIEWED' });
  ok(staffReview.status === 403, 'Staff cannot mark updates as reviewed');
  const empty = await api('POST', `/api/hr/daily-updates/${updateId}/comments`, hrToken, { text: '   ' });
  ok(empty.status === 422, 'Empty comment is rejected');
  const badStatus = await api('PATCH', `/api/hr/daily-updates/${updateId}/review`, hrToken, { status: 'DONE' });
  ok(badStatus.status === 422, 'Invalid review status is rejected');
  const markAlias = await api('POST', `/api/hr/daily-updates/${otherId}/mark-reviewed`, hrToken);
  ok(markAlias.status === 200 && markAlias.body.data.isReviewed === true, 'POST /mark-reviewed alias works');

  console.log('\n--- Reopen review ---');
  const reopenEvt = nextEvent(staffSocket, 'review_reopened');
  const reopen = await api('PATCH', `/api/hr/daily-updates/${updateId}/review`, hrToken, { status: 'PENDING' });
  ok(reopen.status === 200 && reopen.body.data.reviewStatus === 'PENDING', 'HR can move an update back to PENDING');
  const evtReopen = await reopenEvt;
  ok(evtReopen.update.reviewStatus === 'PENDING', 'Staff dashboard receives the reopened status live');

  hrSocket.close();
  staffSocket.close();
  await new Promise((r) => server.close(r));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  console.log(`\nALL ${passed} DAILY UPDATE REVIEW SYNC CHECKS PASSED\n`);
  process.exit(0);
}

run().catch(async (err) => {
  console.error('\nDaily update review sync verification failed:', err);
  try { await mongoose.disconnect(); } catch (_) { /* ignore */ }
  process.exit(1);
});
