# Student-Teacher Appointment Booking

A browser-based appointment booking app built with HTML, CSS, JavaScript, Firebase Authentication, and Cloud Firestore.

## Features

- Student and teacher sign-in
- Student appointment booking and appointment history
- Firestore transaction-based slot reservations to prevent concurrent double-booking
- Teacher availability management
- Teacher appointment management, including completion
- Firebase Authentication and Firestore persistence

## Prerequisites

- A Firebase project
- Email/password sign-in enabled in Firebase Authentication
- Cloud Firestore created
- Node.js and pnpm (or npm)

## Setup

1. Clone this repository.
2. Install dependencies with `pnpm install` (or `npm install`).
3. In the Firebase console, enable **Authentication → Email/Password** and create a Firestore database.
4. Configure the Firebase web app values in `firebase-config.js`. The Firebase web config is a client identifier, not a server secret; protect the database with Firestore Security Rules.
5. Publish the rules in `firestore.rules` to your Firebase project's Firestore database.
6. Start the Vite development server with `pnpm dev` (or `npm run dev`).
7. Create a student account from the sign-up screen.

## Teacher account provisioning

Public sign-up intentionally creates **student** accounts only. Do not let visitors assign themselves the teacher role.

To add a teacher, create the account using a trusted administrator workflow (for example, Firebase Authentication + the Firebase Admin SDK in a private server environment), then create the matching `users/{uid}` Firestore document with `name`, `email`, `role: "teacher"`, and `createdAt`. Never put Admin SDK credentials in this browser repository. The Firestore rules intentionally prevent users from promoting themselves or editing role fields.

## Firestore collections

- `users/{uid}`: profile fields `name`, `email`, `role`, `createdAt`
- `availability/{id}`: `teacherId`, `teacherName`, `date`, `timeSlot`
- `appointments/{id}`: student/teacher IDs and names, date, time slot, deterministic `bookingKey`, reason, status, timestamps
- `bookingSlots/{teacherId_date_timeSlot}`: unique reservation record linked to the appointment

## Important security and deployment notes

- Firestore rules are essential. Frontend role checks are only for user experience and are not an authorization boundary.
- Review the rules against your exact Firebase project and test them with the Firebase Emulator Suite before production deployment.
- Booking now uses a Firestore transaction and a deterministic `bookingSlots` document so concurrent attempts for the same teacher/date/time slot contend on the same record. Firestore rules require the reservation and appointment to be created or cancelled together.
- For a production system, consider moving booking into a trusted Cloud Function and add automated concurrency/security-rule tests.
- Do not commit service-account keys or other server credentials.
- The Vite build script is available via `pnpm build` (or `npm run build`).

## Current limitations

This is a learning/demo project. It needs automated tests, robust booking concurrency control, production error handling, and a verified deployment configuration before handling real student data.


## Automated Firestore rules tests

The repository includes a Firebase Emulator Suite test harness for the security rules.

```bash
npm install
npx firebase emulators:exec --project demo-student-teacher-booking --only firestore "npm run test:rules"
```

The tests cover student-only self-registration, teacher-only availability creation, atomic appointment/slot-lock creation, duplicate-slot rejection, participant-only appointment reads, cancellation/release, and role-constrained teacher-directory queries. The emulator uses the demo project ID and does not connect to or modify a live Firebase project.

GitHub Actions runs this suite for pull requests targeting `main` and pushes to the configured branches. A passing CI run is required before treating the rules as validated.
