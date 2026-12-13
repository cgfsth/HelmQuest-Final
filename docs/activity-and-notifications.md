# Notifications and activity logs

Open **Notifications** on a signed-in student or instructor dashboard. The unread badge updates as new notices arrive, including during the simulation. Open the inbox and choose **Mark as read** or **Mark as unread**. Verified enrollment requests reach the assigned instructor. The student sees an approval notice after signing in. Saved mission and quiz results can notify the student's assigned instructor. A second tab signed into the same account receives read-state updates.

Administrators can open **Activity Logs** and search by user name, ID, action, or detail. The role and module filters can be combined. **Older activity** continues the search through earlier records. Each record shows the actor, role, operation, module, status, and date and time.

The API verifies the signed session, listens to the user's Firestore inbox, and streams updates to the browser. The browser reconnects after network interruptions and closes its stream on logout. The list displays the latest 50 notifications and the badge counts unread notifications across the inbox. Enrollment changes and score results write their notification and activity entries in the same Firestore commit. Other authenticated writes, sign-ins, and sign-outs are recorded as activity. Older entries from `admin_audit_log` are retained through the legacy admin endpoint.

The Express API uses Firebase Admin for both new collections. Merge the [activity rules fragment](../firebase/activity.firestore.rules) into the deployed Firestore rules. Review any wildcard allow rules, because their permissions also apply to matching documents. The first event creates these collections automatically. Preserve streaming and disable proxy buffering for `/api/v1/activity/notifications/stream`.

The backend checks every minute for published activities with a scheduled opening. It logs the opening and notifies the assigned instructor and active students in their class once. When the backend wakes from idle, it checks for activities that opened in the last 24 hours and have not closed.

For a demonstration, leave the instructor's overview open. In a separate browser session, register a student and verify their email, then show the enrollment request appear in the instructor's inbox. Change its read status, approve the student, and sign in as that student to see the approval notice. Then open **Activity Logs** as the administrator and search for the enrollment decision.

The [activity integration test](../backend/tests/activity.test.js) exercises the actual Express routes and an open HTTP stream with an isolated test store. Run it with `npm --prefix backend test -- --runInBand --runTestsByPath tests/activity.test.js`.
