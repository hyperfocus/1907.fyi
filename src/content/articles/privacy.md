---
title: Privacy Policy
description: How 1907.fyi uses Google account information, manages volunteer records, optional notifications, and privacy requests.
section: about
category: policy
tags:
  - privacy
  - data
pubDate: "2026-12-16"
updatedDate: "2026-12-17"
verifiedDate: "2026-12-17"
author: 1907.fyi Editors
draft: false
authority: site-editorial
featured: false
related:
  - terms
  - corrections
  - editorial-standards
---

You can read articles, search, view the calendar and browse volunteer opportunities without signing in. 1907.fyi is an independent resource for members of Lacey Moose Lodge #1907. A website account does not verify Moose membership.

## Google sign-in and your profile

When you choose Google sign-in, Google and Firebase Authentication identify your account. We store a user ID, email address, display name, profile photo URL when available, website role and creation and update times in Cloud Firestore. We use this information to recognize you, display your account, control access and connect you to your volunteer commitments. You and site administrators can view your profile.

The site uses Google sign-in for identity. It does not request access to your Gmail messages, contacts or Google Calendar. We do not sell Google account data or use it for advertising.

## Volunteer registrations

When you register, we save your user ID, a copy of your display name, the opportunity, your registration status, timestamps and a reference to the change history. You can see your own commitments. Volunteer organizers and administrators can see rosters to coordinate the work. Public listings can show the number of filled places. Names and individual registrations stay private.

Cancelling releases your place and records the cancellation. It does not erase the registration history.

## Saved items on My 1907

When you are signed in, you can save educational articles, calendar events, volunteer opportunities and announcements to a private list on My 1907. Each bookmark stores only a type, a stable source identifier, an optional calendar occurrence date and a saved timestamp—not a full copy of the source. Bookmarks belong to your user ID, sync across devices where you are signed in and are not visible to other members. Website administrators do not receive access to another person’s saved items through this site.

You can remove a bookmark from My 1907 at any time. If a source is deleted, unpublished, expired or archived, My 1907 shows that it is unavailable without revealing restricted content. Signing out clears the dashboard from the browser session; it does not by itself erase bookmarks stored in Firestore.

## Notification preferences and device tokens

When you are signed in, you can choose reminder categories, quiet hours in Eastern Time, and whether this browser may receive push notices. Those choices are stored with your user ID. Push is off until you turn it on. Inbox reminders can still be saved when push is off, unless you turn notifications off entirely or turn off that category.

If you allow push, Firebase Cloud Messaging issues a token for this site in this browser. We store that token, a fingerprint of it, a short device label, the browser platform, and timestamps on your account. The token is used only to deliver notices you opted into. It is not shown to other members. Website administrators do not receive your device tokens through this site. You can remove a device, turn push off, or deny notification permission in the browser. An unusable token is removed when delivery fails because the token is no longer registered.

## Delivery processing

A scheduled worker reads your volunteer registrations and saved calendar items to prepare reminder jobs. You cannot create those jobs from the browser. When a reminder is due, we may add an inbox item on My 1907 and, if you opted into push, send a short title, message, and link to this site. Quiet hours delay a notice until the quiet period ends. They do not delete it.

Notices that match this site’s election-content check are not delivered. Reminders are a convenience. They are not an official lodge channel, and a missed or delayed notice can happen.

## Service providers and activity records

We use Google Firebase for hosting, authentication, database storage, and optional message delivery. Delivery processing uses Cloud Run, Cloud Scheduler, and Firebase Cloud Messaging. These services process information to operate and protect the site. Hosting logs may include your IP address, browser, and requested page. See [Google’s Privacy Policy](https://policies.google.com/privacy).

We record changes to calendar events, volunteer opportunities, registrations and announcements so authorized managers can review what changed and when. These records may include account IDs, actions, timestamps and change summaries. Access depends on the manager’s website role.

When an administrator changes another person’s website role through this site, we also store an append-only role-change record with the target account ID, the administrator’s account ID, the previous and new website roles, a short administrative reason and a server timestamp. Those records do not duplicate email addresses or display names. Only website administrators can read them.

## Your device

Your browser can keep you signed in between visits. Sign out on shared devices. We save your theme choice and whether you dismissed the installation prompt. Public pages may be saved for offline reading. The service worker excludes account and administration pages. Search runs in your browser. We use no advertising cookies or third-party analytics.

## Retention and your choices

The site does not automatically expire profiles, volunteer registrations, saved items, notification preferences, device records, inbox items, or change histories. Records can remain until separately removed. You can remove individual bookmarks and push devices yourself on My 1907. You can turn off all notifications, turn off a category, or turn off push and keep the inbox. Signing out or clearing browser data only affects your device. You can also [remove the Google connection](https://myaccount.google.com/connections). Removing access does not erase information already stored by 1907.fyi.

Reminder jobs and delivery logs are operational records used to send or skip a notice and to avoid sending it twice. They are tied to your user ID and are not shown to other members. They remain until separately removed.

To ask about your data, request a correction or request deletion, email [support@1907.fyi](mailto:support@1907.fyi) from the address you use to sign in. We may need to confirm account ownership. Never send a password, sign-in code or private lodge records. Keep personal information out of public issue trackers.

Account removal requires separate handling of your Firebase sign-in account, profile and related records. We review volunteer commitments and change histories separately and explain what can be removed and what remains.
