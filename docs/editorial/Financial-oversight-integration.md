# Editorial batch — financial oversight and local volunteer initiatives

December 24, 2026. Four completed, source-checked articles are ready for application integration and Scott's review. No content describes actual financial results, confidential records, election candidates, or invented local policies.

## Learning Center

Add these three articles to `learningTopics` and `learningTopicGroups` in `src/lib/site.ts`. A new small **Lodge finances & oversight** group is recommended between Committee & officer guidance and Site help. Preserve every existing topic and its group, without duplicating entries.

| Slug | Title | Suggested summary |
| --- | --- | --- |
| lodge-finances | Understanding Lodge Finances | How lodge funds are received, recorded and spent, and how members and officers share responsibility. |
| understanding-financial-reports | How to Read Lodge Financial Reports | Understand the balance sheet, profit and loss, budget and supporting records. |
| financial-review-guide | Understanding the Monthly Financial Review | Learn who performs the review, what they examine and when they report the findings. |

The Financial Review Committee and official Financial Review Form already link to the guide. Preserve the document's official URL and publication metadata. Do not add a parallel unofficial form or financial record collection.

## Get Involved

Add `local-volunteer-initiatives` to `involvementTopics` (title: **Ways to Help at Lacey Moose Lodge 1907**; summary: Local initiatives and practical ways to share skills, participate and suggest projects). Make the article easy to find from Get Involved and link to it from the volunteer board's empty state. Keep the existing Share Your Skills, committee, and real opportunity flows. This page is the useful editorial alternative to the deleted demonstration opportunities, not a set of new opportunity records.

Do not seed volunteer commitments, calendar listings, names, dates or policy. Where the user-facing Calendar can help people find actual membership meetings, use the existing source-backed membership meeting schedule rather than inventing event dates or a second recurrence source.

## Integration and review

- Preserve wording, date metadata, citations, crosslinks, accessibility, navigation conventions, and the approved brand.
- Verify the four article routes, Learning and Get Involved discoverability, existing search indexing, related article links, mobile and desktop rendering, dark mode, and print. Keep the financial tables readable.
- Verify the volunteer empty-state link and both private/public paths. Maintain the existing consent, permission and election safeguards.
- Run repository checks, lint, tests, build, and link validation; include existing CI requirements for a PR into main. Do not merge or deploy.
- Continue on the editorial feature branch so editorial and integration changes are reviewed together in one ready-for-review PR.

## Integration status

The three financial guides form the **Lodge finances & oversight** Learning Center group, between Committee & officer guidance and Site help. **Ways to Help at Lacey Moose Lodge 1907** leads the Get Involved topics and is linked from the volunteer board's sub-navigation and its empty state. Browser tests cover the new group, the volunteer board links, table width at 320px, light and dark themes at four widths, and inline link spacing. No opportunity records, calendar listings or financial records were added.

## Subsequent editorial priorities

1. Event planning and fundraising — approvals, planning, spending and results, practical use of the existing templates.
2. Volunteer and community service — organizing actual activities, participation, and eligible hours.
3. Moose Charities — Mooseheart, Moosehaven and charitable giving.
4. Resolving concerns — constructive routes for questions and official procedures without grievance publication.
5. Local history and a Moose terminology glossary — sourced historical context and terminology that helps members navigate the fraternity.

Publish only complete source-checked articles and real announcements or activities. Do not reintroduce placeholders.
