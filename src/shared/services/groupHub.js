import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { auth, db } from '../../../firebase/config';
import { sendAppNotification } from './backend';

const hubCollection = (groupId, name) => collection(db, 'groups', groupId, name);
const mapDocs = (snapshot) => snapshot.docs.map((item) => ({ id: item.id, ...item.data() }));

const cleanText = (value, max = 2000) => String(value || '').trim().slice(0, max);
const toHubDate = (value) => {
  if (!value) return null;
  if (typeof value.toDate === 'function') return value.toDate();
  if (typeof value.toMillis === 'function') return new Date(value.toMillis());
  if (typeof value.seconds === 'number') return new Date(value.seconds * 1000);
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};
const MAX_TABLE_COLUMNS = 12;
const cleanColumns = (columns = []) => (columns || []).map((column) => cleanText(column, 40)).filter(Boolean);
const validateTableColumns = (columns) => {
  if (columns.length < 2) throw new Error('A table needs at least two column names.');
  if (columns.length > MAX_TABLE_COLUMNS) throw new Error(`A table can have up to ${MAX_TABLE_COLUMNS} columns.`);
  if (new Set(columns.map((column) => column.toLowerCase())).size !== columns.length) {
    throw new Error('Each column name must be unique.');
  }
  return columns;
};

export async function notifyGroupHubMembers(groupId, { title, body, tool, targetId = '' }) {
  try {
    const members = await getDocs(collection(db, 'groups', groupId, 'members'));
    const recipients = members.docs.map((item) => item.id).filter((memberId) => memberId && memberId !== auth.currentUser?.uid);
    if (!recipients.length) return null;
    return await sendAppNotification({
      userIds: recipients,
      title: cleanText(title, 120),
      body: cleanText(body, 240),
      type: 'group_update',
      category: 'Group update',
      url: `/community/${groupId}`,
      data: { groupId, tool, targetId },
    });
  } catch (error) {
    console.warn('Unable to send Group Hub notification:', error?.message || error);
    return null;
  }
}

export const HUB_PERMISSIONS = ['schedules', 'announcements', 'assignments', 'tables', 'polls', 'attendance'];

export const listenGroupSchedules = (groupId, callback) => onSnapshot(
  query(hubCollection(groupId, 'schedules'), orderBy('startAt', 'asc'), limit(50)),
  (snapshot) => callback(mapDocs(snapshot)),
  () => callback([])
);

export const listenGroupAnnouncements = (groupId, callback) => onSnapshot(
  query(hubCollection(groupId, 'hubAnnouncements'), orderBy('publishedAt', 'desc'), limit(50)),
  (snapshot) => callback(mapDocs(snapshot)),
  () => callback([])
);

export const listenGroupHubPermissions = (groupId, callback) => onSnapshot(
  hubCollection(groupId, 'hubPermissions'),
  (snapshot) => callback(mapDocs(snapshot)),
  () => callback([])
);

export const listenGroupAssignments = (groupId, callback) => onSnapshot(
  query(hubCollection(groupId, 'assignments'), orderBy('dueAt', 'asc'), limit(50)),
  (snapshot) => callback(mapDocs(snapshot)),
  () => callback([])
);

export const listenGroupAttendanceSessions = (groupId, callback) => onSnapshot(
  query(hubCollection(groupId, 'attendanceSessions'), orderBy('date', 'desc'), limit(30)),
  (snapshot) => callback(mapDocs(snapshot)),
  () => callback([])
);

export const listenGroupAttendanceRecords = (groupId, callback) => onSnapshot(
  hubCollection(groupId, 'attendanceRecords'),
  (snapshot) => callback(mapDocs(snapshot)),
  () => callback([])
);

// Identifier submissions contain private check-in details. The Firestore rules
// expose this collection only to attendance managers (or the submitting user).
export const listenGroupAttendanceIdentifiers = (groupId, callback) => onSnapshot(
  hubCollection(groupId, 'attendanceIdentifiers'),
  (snapshot) => callback(mapDocs(snapshot)),
  () => callback([])
);

export const listenGroupTables = (groupId, callback) => onSnapshot(
  query(hubCollection(groupId, 'sharedTables'), orderBy('createdAt', 'desc'), limit(30)),
  (snapshot) => callback(mapDocs(snapshot)),
  () => callback([])
);

export const listenGroupTableRows = (groupId, tableId, callback) => {
  if (!tableId) return () => {};
  return onSnapshot(query(collection(db, 'groups', groupId, 'sharedTables', tableId, 'rows'), orderBy('createdAt', 'asc'), limit(100)), (snapshot) => callback(mapDocs(snapshot)), () => callback([]));
};

export async function createGroupAssignment(groupId, input) {
  const title = cleanText(input.title, 160);
  const dueAt = toHubDate(input.dueAt);
  if (!title || !dueAt || dueAt.getTime() <= Date.now()) throw new Error('An assignment title and future due date are required.');
  const ref = await addDoc(hubCollection(groupId, 'assignments'), {
    groupId, title, dueAt, description: cleanText(input.description),
    category: cleanText(input.category, 40) || 'Assignment',
    priority: ['low', 'normal', 'high'].includes(input.priority) ? input.priority : 'normal',
    attachment: input.attachment || null,
    creatorId: auth.currentUser?.uid || '', createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
  });
  await notifyGroupHubMembers(groupId, { title: 'New assignment', body: title, tool: 'assignment', targetId: ref.id });
  return ref.id;
}

export async function setAssignmentProgress(groupId, assignmentId, completed) {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Sign in to update your progress.');
  const ref = doc(db, 'groups', groupId, 'assignmentProgress', `${assignmentId}_${uid}`);
  const existing = await getDoc(ref);
  if (completed) {
    if (existing.exists()) return;
    return setDoc(ref, { groupId, assignmentId, userId: uid, completedAt: serverTimestamp() });
  }
  if (!existing.exists()) return;
  if (existing.data().userId !== uid) throw new Error('You can only update your own assignment progress.');
  return deleteDoc(ref);
}

export const listenAssignmentProgress = (groupId, callback) => onSnapshot(hubCollection(groupId, 'assignmentProgress'), (snapshot) => callback(mapDocs(snapshot)), () => callback([]));

export async function createAttendanceSession(groupId, input) {
  const title = cleanText(input.title, 120);
  const identifierLabel = cleanText(input.identifierLabel, 40) || 'Matric number';
  const date = new Date(input.date);
  if (!title || Number.isNaN(date.getTime())) throw new Error('A session title and date are required.');
  const ref = await addDoc(hubCollection(groupId, 'attendanceSessions'), { groupId, title, identifierLabel, date, creatorId: auth.currentUser?.uid || '', createdAt: serverTimestamp() });
  await notifyGroupHubMembers(groupId, { title: 'Attendance is open', body: title, tool: 'attendance', targetId: ref.id });
  return ref.id;
}

export async function checkInToAttendance(groupId, sessionId, identifierLabel, identifierValue) {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Sign in to check in.');
  const label = cleanText(identifierLabel, 40) || 'Matric number';
  const value = cleanText(identifierValue, 100);
  if (!value) throw new Error(`Enter your ${label.toLowerCase()}.`);
  const recordId = `${sessionId}_${uid}`;
  const batch = writeBatch(db);
  batch.set(doc(db, 'groups', groupId, 'attendanceRecords', recordId), { groupId, sessionId, userId: uid, status: 'present', checkedInAt: serverTimestamp() });
  batch.set(doc(db, 'groups', groupId, 'attendanceIdentifiers', recordId), { groupId, sessionId, userId: uid, label, value, submittedAt: serverTimestamp() });
  return batch.commit();
}

export async function createGroupTable(groupId, input) {
  const title = cleanText(input.title, 100);
  const columns = validateTableColumns(cleanColumns(input.columns?.length ? input.columns : [input.firstColumn, input.secondColumn]));
  if (!title) throw new Error('Add a name for this table.');
  const ref = await addDoc(hubCollection(groupId, 'sharedTables'), { groupId, title, firstColumn: columns[0], secondColumn: columns[1], columns, creatorId: auth.currentUser?.uid || '', createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
  return ref.id;
}

export async function addGroupTableRow(groupId, tableId, input) {
  const firstValue = cleanText(input.firstValue, 180);
  const secondValue = cleanText(input.secondValue, 180);
  if (!firstValue || !secondValue) throw new Error('Complete both table values.');
  const values = Object.fromEntries(Object.entries(input.values || {}).map(([key, value]) => [cleanText(key, 40), cleanText(value, 180)]).filter(([key, value]) => key && value));
  const ref = await addDoc(collection(db, 'groups', groupId, 'sharedTables', tableId, 'rows'), { firstValue, secondValue, values, creatorId: auth.currentUser?.uid || '', createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
  return ref.id;
}

export async function updateGroupTable(groupId, tableId, changes) {
  const columns = changes.columns ? validateTableColumns(cleanColumns(changes.columns)) : null;
  const tableRef = doc(db, 'groups', groupId, 'sharedTables', tableId);
  const next = { ...changes, ...(columns ? { columns, firstColumn: columns[0], secondColumn: columns[1] } : {}), updatedAt: serverTimestamp() };
  if (!columns) return updateDoc(tableRef, next);

  const current = await getDoc(tableRef);
  if (!current.exists()) throw new Error('This table no longer exists.');
  const oldColumns = current.data()?.columns?.length ? current.data().columns : [current.data()?.firstColumn, current.data()?.secondColumn].filter(Boolean);
  const rows = await getDocs(collection(db, 'groups', groupId, 'sharedTables', tableId, 'rows'));
  const rowUpdates = rows.docs.map((row) => {
    const data = row.data();
    const values = Object.fromEntries(columns.map((column, index) => {
      const oldIndex = oldColumns.includes(column) ? oldColumns.indexOf(column) : index;
      const oldColumn = oldColumns[oldIndex];
      const value = data.values?.[oldColumn] ?? (oldIndex === 0 ? data.firstValue : oldIndex === 1 ? data.secondValue : '');
      return [column, value];
    }));
    return { ref: row.ref, values };
  });

  // A Firestore batch supports 500 writes. Keep the table update and each row
  // migration safely within that limit, even for a large shared table.
  for (let start = 0; start < Math.max(rowUpdates.length, 1); start += 499) {
    const batch = writeBatch(db);
    if (start === 0) batch.update(tableRef, next);
    rowUpdates.slice(start, start + 499).forEach(({ ref, values }) => {
      batch.update(ref, { values, firstValue: values[columns[0]] || '', secondValue: values[columns[1]] || '', updatedAt: serverTimestamp() });
    });
    await batch.commit();
  }
}

export async function deleteGroupTable(groupId, tableId) {
  const rows = await getDocs(collection(db, 'groups', groupId, 'sharedTables', tableId, 'rows'));
  for (let start = 0; start < rows.docs.length; start += 500) {
    const batch = writeBatch(db);
    rows.docs.slice(start, start + 500).forEach((row) => batch.delete(row.ref));
    await batch.commit();
  }
  await deleteDoc(doc(db, 'groups', groupId, 'sharedTables', tableId));
}

export async function addGroupTableColumn(groupId, tableId, column) {
  const label = cleanText(column, 40);
  if (!label) throw new Error('Add a column name.');
  const table = await getDoc(doc(db, 'groups', groupId, 'sharedTables', tableId));
  if (!table.exists()) throw new Error('This table no longer exists.');
  const columns = table.data().columns?.length ? table.data().columns : [table.data().firstColumn, table.data().secondColumn].filter(Boolean);
  await updateGroupTable(groupId, tableId, { columns: [...columns, label] });
}

export async function removeGroupTableColumn(groupId, tableId, column) {
  const table = await getDoc(doc(db, 'groups', groupId, 'sharedTables', tableId));
  if (!table.exists()) throw new Error('This table no longer exists.');
  const columns = table.data().columns?.length ? table.data().columns : [table.data().firstColumn, table.data().secondColumn].filter(Boolean);
  const nextColumns = columns.filter((item) => item !== column);
  if (nextColumns.length === columns.length) throw new Error('That column no longer exists.');
  await updateGroupTable(groupId, tableId, { columns: nextColumns });
}

export async function updateGroupTableRow(groupId, tableId, rowId, input) {
  const values = Object.fromEntries(Object.entries(input.values || {}).map(([key, value]) => [cleanText(key, 40), cleanText(value, 180)]).filter(([key, value]) => key && value));
  await updateDoc(doc(db, 'groups', groupId, 'sharedTables', tableId, 'rows', rowId), { values, firstValue: cleanText(input.firstValue, 180), secondValue: cleanText(input.secondValue, 180), updatedAt: serverTimestamp() });
}

export async function deleteGroupTableRow(groupId, tableId, rowId) {
  await deleteDoc(doc(db, 'groups', groupId, 'sharedTables', tableId, 'rows', rowId));
}

export async function updateGroupAssignment(groupId, assignmentId, changes) {
  const next = { ...changes };
  if (Object.prototype.hasOwnProperty.call(next, 'dueAt')) {
    next.dueAt = toHubDate(next.dueAt);
    if (!next.dueAt || next.dueAt.getTime() <= Date.now()) throw new Error('Choose a future due date for the assignment.');
  }
  await updateDoc(doc(db, 'groups', groupId, 'assignments', assignmentId), { ...next, updatedAt: serverTimestamp() });
}

export async function deleteGroupAssignment(groupId, assignmentId) {
  await deleteDoc(doc(db, 'groups', groupId, 'assignments', assignmentId));
}

export async function updateAttendanceSession(groupId, sessionId, changes) {
  await updateDoc(doc(db, 'groups', groupId, 'attendanceSessions', sessionId), { ...changes, updatedAt: serverTimestamp() });
}

export async function deleteAttendanceSession(groupId, sessionId) {
  await deleteDoc(doc(db, 'groups', groupId, 'attendanceSessions', sessionId));
}

export async function createGroupSchedule(groupId, input) {
  const courseCode = cleanText(input.courseCode, 40);
  const title = cleanText(input.title, 120);
  const venue = cleanText(input.venue, 160);
  const startAt = new Date(input.startAt);
  const endAt = input.endAt ? new Date(input.endAt) : null;
  if (!courseCode || !title || !venue || Number.isNaN(startAt.getTime()) || (endAt && (Number.isNaN(endAt.getTime()) || endAt <= startAt))) {
    throw new Error('Course code, title, venue, and a valid start time are required.');
  }
  const ref = await addDoc(hubCollection(groupId, 'schedules'), {
    groupId,
    courseCode,
    title,
    venue,
    lecturer: cleanText(input.lecturer, 120),
    description: cleanText(input.description),
    startAt,
    endAt,
    classType: cleanText(input.classType, 40),
    status: 'scheduled',
    reminderMinutes: input.remindersEnabled === false ? [] : [30, 0],
    creatorId: auth.currentUser?.uid || '',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  await notifyGroupHubMembers(groupId, { title: 'New class scheduled', body: `${courseCode}: ${title} · ${venue}`, tool: 'schedule', targetId: ref.id });
  return ref.id;
}

export async function updateGroupSchedule(groupId, scheduleId, changes) {
  const updates = { ...changes, updatedAt: serverTimestamp() };
  if (changes.status === 'cancelled') updates.cancelledAt = serverTimestamp();
  else if (changes.status === 'scheduled') updates.cancelledAt = null;
  await updateDoc(doc(db, 'groups', groupId, 'schedules', scheduleId), updates);
}

export async function deleteGroupSchedule(groupId, scheduleId) {
  await deleteDoc(doc(db, 'groups', groupId, 'schedules', scheduleId));
}

export async function createGroupAnnouncement(groupId, input) {
  const title = cleanText(input.title, 160);
  const description = cleanText(input.description);
  if (!title || !description) throw new Error('An announcement title and description are required.');
  const ref = await addDoc(hubCollection(groupId, 'hubAnnouncements'), {
    groupId,
    title,
    description,
    priority: input.priority === 'important' ? 'important' : 'normal',
    category: cleanText(input.category, 40) || 'General',
    pinned: Boolean(input.pinned),
    status: 'published',
    creatorId: auth.currentUser?.uid || '',
    publishedAt: serverTimestamp(),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  await notifyGroupHubMembers(groupId, { title: input.priority === 'important' ? `Important: ${title}` : 'New group update', body: description, tool: 'announcement', targetId: ref.id });
  return ref.id;
}

export async function updateGroupAnnouncement(groupId, announcementId, changes) {
  await updateDoc(doc(db, 'groups', groupId, 'hubAnnouncements', announcementId), { ...changes, updatedAt: serverTimestamp() });
}

export async function deleteGroupAnnouncement(groupId, announcementId) {
  await deleteDoc(doc(db, 'groups', groupId, 'hubAnnouncements', announcementId));
}

export async function setGroupHubPermissions(groupId, memberId, permissions) {
  const allowed = [...new Set((permissions || []).filter((permission) => HUB_PERMISSIONS.includes(permission)))];
  const ref = doc(db, 'groups', groupId, 'hubPermissions', memberId);
  if (!allowed.length) return deleteDoc(ref);
  return setDoc(ref, {
    groupId,
    memberId,
    permissions: allowed,
    grantedBy: auth.currentUser?.uid || '',
    updatedAt: serverTimestamp(),
  }, { merge: true });
}

export async function writeGroupHubAudit(groupId, action, targetId = '') {
  await addDoc(hubCollection(groupId, 'hubAuditLogs'), {
    groupId,
    action: cleanText(action, 100),
    targetId: cleanText(targetId, 200),
    actorId: auth.currentUser?.uid || '',
    createdAt: serverTimestamp(),
  });
}
