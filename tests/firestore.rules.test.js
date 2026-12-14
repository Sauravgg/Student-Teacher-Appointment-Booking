import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  where
} from 'firebase/firestore';

const projectId = 'demo-student-teacher-booking';
const teacherId = 'teacher-1';
const studentId = 'student-1';
const date = '2026-12-20';
const timeSlot = '10:00 AM';
const availabilityId = 'availability-1';
const bookingKey = `${teacherId}_${date}_${timeSlot}`;

let testEnv;

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId,
    firestore: {
      rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8')
    }
  });
});

afterAll(async () => {
  await testEnv.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, 'users', teacherId), {
      name: 'Teacher One',
      email: 'teacher@example.test',
      role: 'teacher',
      createdAt: new Date()
    });
    await setDoc(doc(db, 'users', studentId), {
      name: 'Student One',
      email: 'student@example.test',
      role: 'student',
      createdAt: new Date()
    });
    await setDoc(doc(db, 'users', 'student-2'), {
      name: 'Student Two',
      email: 'student2@example.test',
      role: 'student',
      createdAt: new Date()
    });
    await setDoc(doc(db, 'availability', availabilityId), {
      teacherId,
      teacherName: 'Teacher One',
      date,
      timeSlot: [timeSlot]
    });
  });
});

function dbFor(uid) {
  return testEnv.authenticatedContext(uid).firestore();
}

async function createBooking(db, appointmentId = 'appointment-1', bookingStudentId = studentId) {
  const lockRef = doc(db, 'bookingSlots', bookingKey);
  const appointmentRef = doc(db, 'appointments', appointmentId);

  await runTransaction(db, async (transaction) => {
    transaction.set(lockRef, {
      appointmentId,
      studentId: bookingStudentId,
      teacherId,
      availabilityId,
      date,
      timeSlot,
      status: 'scheduled',
      createdAt: serverTimestamp()
    });
    transaction.set(appointmentRef, {
      studentId: bookingStudentId,
      studentName: bookingStudentId === studentId ? 'Student One' : 'Student Two',
      teacherId,
      teacherName: 'Teacher One',
      availabilityId,
      date,
      timeSlot,
      bookingKey,
      reason: 'Project discussion',
      status: 'scheduled',
      createdAt: serverTimestamp()
    });
  });
}

describe('Firestore security rules', () => {
  it('allows public registration to create a student profile only', async () => {
    const db = dbFor('new-student');
    await assertSucceeds(setDoc(doc(db, 'users', 'new-student'), {
      name: 'New Student',
      email: 'new@example.test',
      role: 'student',
      createdAt: new Date()
    }));

    await assertFails(setDoc(doc(db, 'users', 'new-teacher'), {
      name: 'Self-appointed Teacher',
      email: 'teacher2@example.test',
      role: 'teacher',
      createdAt: new Date()
    }));
  });

  it('allows teacher availability creation but rejects student creation', async () => {
    const teacherDb = dbFor(teacherId);
    const studentDb = dbFor(studentId);
    const availability = {
      teacherId,
      teacherName: 'Teacher One',
      date: '2026-12-21',
      timeSlot: ['11:00 AM']
    };

    await assertSucceeds(setDoc(doc(teacherDb, 'availability', 'teacher-slot'), availability));
    await assertFails(setDoc(doc(studentDb, 'availability', 'student-slot'), availability));
  });

  it('allows a student to atomically create an appointment and its slot lock', async () => {
    const db = dbFor(studentId);
    await assertSucceeds(createBooking(db));

    const appointment = await getDoc(doc(db, 'appointments', 'appointment-1'));
    const lock = await getDoc(doc(db, 'bookingSlots', bookingKey));
    expect(appointment.exists()).toBe(true);
    expect(lock.exists()).toBe(true);
    expect(lock.data().appointmentId).toBe('appointment-1');
  });

  it('rejects a second reservation for an already locked slot', async () => {
    const db = dbFor(studentId);
    await createBooking(db);
    await assertFails(createBooking(db, 'appointment-duplicate'));
  });

  it('allows only the appointment participant to read the appointment', async () => {
    const studentDb = dbFor(studentId);
    await createBooking(studentDb);

    await assertSucceeds(getDoc(doc(studentDb, 'appointments', 'appointment-1')));
    await assertFails(getDoc(doc(dbFor('unrelated-user'), 'appointments', 'appointment-1')));
  });

  it('allows cancellation to release the matching slot lock atomically', async () => {
    const db = dbFor(studentId);
    await createBooking(db);

    await assertSucceeds(runTransaction(db, async (transaction) => {
      transaction.update(doc(db, 'appointments', 'appointment-1'), {
        status: 'cancelled',
        updatedAt: serverTimestamp()
      });
      transaction.update(doc(db, 'bookingSlots', bookingKey), {
        status: 'cancelled',
        updatedAt: serverTimestamp()
      });
    }));

    const lock = await getDoc(doc(db, 'bookingSlots', bookingKey));
    expect(lock.data().status).toBe('cancelled');
  });

  it('does not allow students to mark appointments completed', async () => {
    const db = dbFor(studentId);
    await createBooking(db);

    await assertFails(setDoc(doc(db, 'appointments', 'appointment-1'), {
      status: 'completed'
    }, { merge: true }));
  });



  it('allows only one of two concurrent students to reserve the same slot', async () => {
    const attempts = await Promise.allSettled([
      createBooking(dbFor(studentId), 'concurrent-appointment-1'),
      createBooking(dbFor('student-2'), 'concurrent-appointment-2', 'student-2')
    ]);

    expect(attempts.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(attempts.filter((result) => result.status === 'rejected')).toHaveLength(1);

    const lock = await getDoc(doc(dbFor(studentId), 'bookingSlots', bookingKey));
    expect(lock.exists()).toBe(true);
    expect(['concurrent-appointment-1', 'concurrent-appointment-2'])
      .toContain(lock.data().appointmentId);
  });

  it('allows a cancelled slot to be booked again by the same student', async () => {
    const db = dbFor(studentId);
    await createBooking(db);

    await assertSucceeds(runTransaction(db, async (transaction) => {
      transaction.update(doc(db, 'appointments', 'appointment-1'), {
        status: 'cancelled',
        updatedAt: serverTimestamp()
      });
      transaction.update(doc(db, 'bookingSlots', bookingKey), {
        status: 'cancelled',
        updatedAt: serverTimestamp()
      });
    }));

    await assertSucceeds(runTransaction(db, async (transaction) => {
      transaction.set(doc(db, 'bookingSlots', bookingKey), {
        appointmentId: 'appointment-2',
        studentId,
        teacherId,
        availabilityId,
        date,
        timeSlot,
        status: 'scheduled',
        createdAt: serverTimestamp()
      });
      transaction.set(doc(db, 'appointments', 'appointment-2'), {
        studentId,
        studentName: 'Student One',
        teacherId,
        teacherName: 'Teacher One',
        availabilityId,
        date,
        timeSlot,
        bookingKey,
        reason: 'Follow-up discussion',
        status: 'scheduled',
        createdAt: serverTimestamp()
      });
    }));

    expect((await getDoc(doc(db, 'bookingSlots', bookingKey))).data().appointmentId)
      .toBe('appointment-2');
  });

  it('allows the assigned teacher to complete an appointment and its slot lock', async () => {
    const studentDb = dbFor(studentId);
    await createBooking(studentDb);
    const teacherDb = dbFor(teacherId);

    await assertSucceeds(runTransaction(teacherDb, async (transaction) => {
      transaction.update(doc(teacherDb, 'appointments', 'appointment-1'), {
        status: 'completed',
        updatedAt: serverTimestamp()
      });
      transaction.update(doc(teacherDb, 'bookingSlots', bookingKey), {
        status: 'completed',
        updatedAt: serverTimestamp()
      });
    }));

    expect((await getDoc(doc(teacherDb, 'bookingSlots', bookingKey))).data().status)
      .toBe('completed');
  });

  it('rejects an unfiltered user-directory query and profile mutation', async () => {
    const db = dbFor(studentId);
    await assertFails(getDocs(collection(db, 'users')));
    await assertFails(setDoc(doc(db, 'users', studentId), {
      name: 'Changed Name',
      email: 'student@example.test',
      role: 'teacher',
      createdAt: new Date()
    }));
    await assertFails(deleteDoc(doc(db, 'users', studentId)));
  });

  it('requires teacher-directory queries to constrain results to teacher profiles', async () => {
    const db = dbFor(studentId);
    const constrainedQuery = query(collection(db, 'users'), where('role', '==', 'teacher'));
    await assertSucceeds(getDocs(constrainedQuery));
  });
});
