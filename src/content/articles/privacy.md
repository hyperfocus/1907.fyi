---
title: Privacy
description: What 1907.fyi stores on your device, what optional Google sign-in stores, and how hosting logs fit in.
section: about
category: policy
tags:
  - privacy
  - data
pubDate: "2026-12-16"
updatedDate: "2026-12-16"
verifiedDate: "2026-12-16"
author: 1907.fyi Editors
draft: false
authority: site-editorial
featured: false
related:
  - corrections
  - editorial-standards
---

1907.fyi is a reading site first. You can open educational pages, search, and published listings without creating an account.

Optional Google sign-in exists for write actions and the administrative portal. It is not a Moose International membership check, and this site must not become a lodge membership directory.

## Information this site does not collect by default

Browsing alone does not ask for your membership number, home address, or phone number. Do not send private member records, executive-session material, or allegations to the site or through public issue trackers.

There are no advertising cookies and no analytics service in this version of the site.

## Optional account information

If you choose **Sign in with Google**, Firebase Authentication stores the account identifiers Google provides for that sign-in (typically email address, display name, and photo URL). This site also keeps a minimal Firestore profile with your role on 1907.fyi. New accounts start as participating members with no elevated privileges.

Sign-out ends the browser session on this device. It does not delete cloud records.

Deleting a Firebase Authentication account and deleting the Firestore profile are **separate** operations. Removing one does not automatically remove the other. An administrator must delete each record deliberately when account removal is requested. Clearing site data on your device removes local session state only; it does not delete the Authentication account or the Firestore profile.

## Information stored on your device

**Theme.** If you choose a light, dark, or system color theme, that choice is saved in your browser’s local storage under the name `theme`. It stays on your device.

**Install banner.** If you dismiss the install prompt, that choice is saved locally so the banner stays quiet for a while.

**Pages for offline reading.** If you use the installed site, or if your browser keeps a service worker, public pages you open can be saved on the device so they can open again without a connection. While you are online, the site asks the network for a fresh page first, so a saved copy is a fallback rather than the copy you keep seeing. Account and administrative pages are not kept in that cache.

You can remove local data by clearing this site’s data in your browser, or by removing the home-screen icon and clearing the site.

## Search

Search runs in your browser against an index that is part of this website. The words you type are not sent to a separate search vendor by this site.

## Hosting

The public site is prepared for Firebase Hosting. A host can keep ordinary server logs, such as an IP address, the page requested, and the browser name, as part of running the network. This project does not add its own tracking on top of that. No hosting or Firebase service-account credentials are stored in the repository.

## Corrections and privacy

A correction request sent through the repository issue tracker is as public as that tracker. Do not put private member information in an issue. See [Corrections](/about/corrections/).
