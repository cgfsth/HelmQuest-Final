# Student and instructor account email

- A student registers with their student ID and an `@dnsc.edu.ph` email address. On **Verify Your Email**, **Check verification status** only reads the registration status. Open the latest Firebase email link, choose **Continue**, then select **Confirm email** in HelmQuest. Return to the original tab and check the status or sign in again. **Resend Verification Email** is available after 60 seconds. The new link replaces the previous one.
- Verified students can sign in and use **Overview** and **Settings** before enrollment. **No subjects yet** shows their student ID and registered email. The instructor opens **Students → Enroll a student** and assigns a published subject. The student selects **Check enrollment** to open the assigned subject without signing out. On subsequent visits, the subject is available under **Syllabus & Lessons**.
- In **Instructor accounts → Add Instructor**, the administrator enters a name and an `@dnsc.edu.ph` email address and chooses or generates a temporary password. After the verification email is sent, the administrator can show or copy the password in that same dialog. Share it privately with the instructor before closing the dialog. The password cannot be retrieved later.
- The instructor opens the Firebase Authentication email, selects **Continue**, then **Confirm email** in HelmQuest. Sign in to **Instructor Console** using the temporary password supplied by the administrator. The instructor lands on **Dashboard Overview**. Select **Change password** in the dashboard reminder or **Open Settings** in **Notifications**. In **Settings**, enter the temporary password, choose and confirm a different password, then select **Update password**. Both reminders disappear and the instructor stays signed in.
- The temporary password expires 48 hours after issuance. Temporary sessions expire at the earlier of the usual session deadline and the password deadline. Renewing an invitation or changing the password invalidates previous temporary sessions.
- Only an administrator can renew an invitation. Use **Resend invitation** for an unsent invitation or **Reset & Resend** for an expired password. Enter or generate a new password and share it privately. Each new invitation replaces the previous link and password and needs confirmation, even if the mailbox was previously verified in Firebase. Wait at least one minute between successful sends. Activated accounts keep their existing sign-in.
- A student or activated instructor can choose **Forgot password?** in their portal. Password reset links expire after 30 minutes and can be used once.
- Existing students sign in with their saved password and verify their registered address through Firebase if needed. Their student record, grades, and enrollment stay in the existing Firestore document. The administrator sign-in continues to use its separate backend configuration.

## Configure Firebase email verification

Set `HELMQUEST_PUBLIC_URL` on the backend to the frontend's HTTPS URL. Add its hostname to Firebase Authentication **Settings → Authorized domains** for [verification email continuation URLs](https://firebase.google.com/docs/auth/web/passing-state-in-email-actions). Local development defaults to `http://localhost:5174` and requires localhost to be authorized. Configure `VITE_API_BASE_URL` on the frontend to reach the same backend. Deploy both changes together.

If `HELMQUEST_PUBLIC_URL` is missing in production, both roles can use `https://helmquest-ui.onrender.com` only when that exact site appears in the backend's `ALLOWED_ORIGINS`. Other deployments must specify their public URL. If verification fails, check the backend log for `Student verification email failed`, `Instructor invitation email failed`, or `Resend instructor invitation failed`. For `INVALID_VERIFICATION_URL`, check the public HTTPS URL. For `UNAUTHORIZED_DOMAIN` or `UNAUTHORIZED_CONTINUE_URI`, check the hostname in Firebase Authentication.

Instructor invitations use the same Firebase verification email as students. The backend exchanges the instructor's custom token for a Firebase ID token server-side and sends a verification link. The instructor profile stores a bcrypt hash. The password stays out of the email, URL, invitation record, and confirmation response. Confirming consumes the one-time verification record after Firebase confirms the matching address and UID. Student and instructor accounts have independent passwords, roles, and confirmations even when they share a Firebase identity.

The backend requests a Firebase verification email with a one-time continuation token in the URL fragment. It stores the token digest in `accountEmailActions` for up to one hour of validity. Opening the HelmQuest page shows a confirmation button. Only submitting that form with a valid token and a matching verified Firebase user records the email confirmation. Signing in and checking status cannot write verification timestamps. The dashboard requires a refreshed Firebase ID token and the confirmed registration. Training access also requires enrollment.

Existing enrolled students retain their verification. Pending students without an assigned instructor or subject who were marked verified by the former Firebase status check must sign in and select **Resend Verification Email** once. Links issued before this change lack the registration token.

Merge [student access rules](../firebase/student-access.firestore.rules) into the existing Firestore rules. Exclude the listed collections from any broader wildcard allowances, since Firestore grants access if any matching rule permits it. Student profiles and training writes go through the API. The rule checks both the verified Firebase identity and active enrollment for direct reads of a student's training records. [Firebase Auth in rules](https://firebase.google.com/docs/rules/rules-and-auth)

## Configure the sender

Student verification and instructor invitations use Firebase Authentication. **Forgot password?** for either role still uses Gmail or Resend. On the **backend** Render service, set the variables in [backend/.env.example](../backend/.env.example).

| Variable | Value |
| --- | --- |
| `ACCOUNT_EMAIL_PROVIDER` | `gmail` for Gmail API delivery. The default is `resend`. |
| `ACCOUNT_EMAIL_FROM` | Sender such as `HelmQuest <helmquest-sender@gmail.com>` for Gmail, or a verified sender for Resend. |
| `HELMQUEST_PUBLIC_URL` | Public frontend URL used in message links. |
| `AUTH_SESSION_SECRET` | A stable private secret shared by backend instances for signing HelmQuest sessions and student verification challenges. |

### Gmail API

1. Sign in to Google with the Gmail account that will send HelmQuest emails. For a single sender you control, create a Google Cloud project in **Personal mode** and a **Web application** OAuth client with `https://developers.google.com/oauthplayground` as an authorized redirect URI. Enable Gmail API in that project. The students only receive mail, so only the sender account authorizes the Google client. If you use an existing External project in Testing, add the sender as a test user. [Google Auth Platform setup](https://support.google.com/cloud/answer/15544987)
2. In Google's OAuth 2.0 Playground, open the settings and enable **Use your own OAuth credentials**. Enter the project's client ID and secret, use the scope `https://www.googleapis.com/auth/gmail.send`, and authorize with the Gmail account that will send HelmQuest emails. Exchange the authorization code for tokens and copy the **refresh token**. A Gmail refresh token for an external OAuth app in Testing normally expires after seven days. [OAuth Playground](https://developers.google.com/oauthplayground/) · [Google refresh token expiration](https://developers.google.com/identity/protocols/oauth2#expiration)
3. In the Render API service's Environment settings, set `ACCOUNT_EMAIL_PROVIDER=gmail`, `ACCOUNT_EMAIL_FROM` to the authorized sender, and `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, and `GMAIL_REFRESH_TOKEN` to the values from Google. Keep OAuth credentials in Render's backend environment. [Render environments](https://render.com/docs/configure-environment-variables)

### Resend

Set `RESEND_API_KEY` to a sending key and `ACCOUNT_EMAIL_FROM` to a verified sender. The `onboarding@resend.dev` test sender can deliver to the Resend account's own email address. Keep the key on the backend and turn off link tracking for account mail so reset links go straight to HelmQuest. [Resend test sender restrictions](https://resend.com/docs/knowledge-base/403-error-resend-dev-domain)

Merge the [account mail rules](../firebase/account-email.firestore.rules) and [activity rules](../firebase/activity.firestore.rules) into the live Firestore rules. Exclude these collections from broader client grants. The backend stores password reset token digests with expiration times and consumes each valid token in a Firestore transaction.

## Verify against the deployed system

Use designated test mailboxes. Register with a DNSC address and select **Check verification status** before opening the email. Confirm that enrollment remains blocked, including for an address previously verified in Firebase. Open the link and select **Continue**. Check again before selecting **Confirm email** and verify that the registration still shows as unconfirmed. Confirm, check again, and verify that **Check enrollment** appears. Enroll the student in a published subject and check that the student can open it.

Create a test instructor, confirm the verification link and sign in with the temporary password. Check the dashboard and notification reminders. Change the password in Settings and confirm the reminders disappear without signing out. Sign out and check that only the new password works. Recover each role through Forgot Password and verify that reusing a reset link fails.

The automated tests use a test mail transport and isolated records. Actual inbox delivery requires the production sender configuration.
