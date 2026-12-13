# HelmQuest final submission

## LMS draft

| Field | Entry |
| --- | --- |
| Group number and members | Use the official group roster. |
| Project | HelmQuest |
| Project type | Web-based system |
| GitHub repository | [cgfsth/HelmQuest-Final](https://github.com/cgfsth/HelmQuest-Final). Link evidence to the submitted commit once the final changes are published. |
| Hosted system | Add the public frontend URL after verifying sign-in and training workflows on that deployment. |
| Test accounts | Supply one designated student, instructor, and administrator through the LMS. Seed the student and instructor with a sample class, syllabus, activity, and results. |
| Attachments | Final system demo `.mp4` and illustrated user manual `.pdf`. Use `GroupNumber_HelmQuest_DemoVideo.mp4` and `GroupNumber_HelmQuest_UserManual.pdf` with your actual group number. |

The project runs in a browser, so the web deployment is the executable deliverable. Section IV's mobile and desktop installer distribution page does not apply to this project type.

## Feature evidence

| Checklist requirement | Source and evidence to capture |
| --- | --- |
| Real-time notifications | [Notification inbox](../src/components/NotificationInbox.vue), [stream and read state](../backend/routes/activityRouter.js), and [enrollment events](../backend/routes/students.js). Record the instructor watching a new enrollment appear and the badge change without a refresh. |
| Activity logs and audit trail | [Activity writer](../backend/services/activity.js), [score events](../backend/services/scorePersistence.js), and [administrator audit view](../src/components/admin/ActivityLog.vue). Record the same enrollment transaction in the audit log and filter for it by role and search term. |
| Student registration email, student and instructor password reset, and emailed instructor temporary credentials | [Account email implementation and deployment setup](account-email.md). Capture actual received messages and the instructor's required first password change after configuring the live sender. |
| Role-based documentation | The local submission folder contains the 46-page illustrated manual with **Notifications** and **Activity Logs**. The three evidence screenshots were taken in the actual HelmQuest UI with an isolated sample class. |
| Complete GitHub source | Use the submitted commit and confirm the reviewer can access the repository and download its Git LFS assets. |

## Demo recording plan

1. Open the public HelmQuest URL. Introduce its purpose, three portals, and free sail. Show the browser and controls used for the simulator.
2. Start with separate sessions. Open an instructor dashboard in one and register a sample student in the other. Keep the instructor's page in view as the notification arrives. Show the badge, read/unread controls, and enrollment approval.
3. As the student, open the approval notice, syllabus, lesson PDF and video link. Walk through the published lessons and their distinct practical activities. Show boat controls, buoy material, chart work, the vessel exercise, safe docking and anchoring, quiz submission, safety deductions, results, XP/rank, training history, leaderboard, and account settings.
4. As the instructor, review overview, class and enrollment, student records and export. Create or edit a syllabus and lesson, add a PDF and video link, build a mission and quiz, configure buoy learning content, and show the retake setting. Demonstrate safe deletion with temporary sample content.
5. As administrator, show overview, instructor management, global student management and transfer, syllabus assignment, and the searchable **Activity Logs** entry from the earlier workflow.
6. Replay the recording once to confirm each enabled feature and role is demonstrated, the text is legible, and account secrets and private student data are out of frame.
