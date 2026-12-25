import type { LeadershipRosterSource } from './config';

/**
 * Administrator wording that depends on the roster release. With `static`, publishing writes the
 * public record but /learn/leadership-directory/ still renders the reviewed roster without photos, so
 * no message may say the public page already shows an entry or its photo.
 */
export function leadershipAdminText(source: LeadershipRosterSource) {
  const live = source === 'live';
  return {
    live,
    releaseNote: live
      ? ''
      : 'The public leadership page still shows the reviewed roster, without photos. Publishing here prepares each entry for the live directory; nothing you publish appears on the public page until the live directory is released.',
    saved: live ? 'Changes saved. Publish to update the public page.' : 'Changes saved. Publish to include them in the live directory.',
    created: 'Entry created. It is not published yet.',
    photoAttached: live
      ? 'A photo is attached. The public page shows it after you publish.'
      : 'A photo is attached. Publish to include it in the live directory.',
    photoSaved: live ? 'Photo saved. Publish to show it on the public page.' : 'Photo saved. Publish to include it in the live directory.',
    altSaved: live ? 'Photo description saved. Publish to update the public page.' : 'Photo description saved. Publish to include it in the live directory.',
    photoRemovedPublished: live
      ? 'Photo removed from this entry. Publish to remove it from the public page.'
      : 'Photo removed from this entry. Publish to remove it from the live directory.',
    noteNone: 'Create the entry first.',
    notePublished: live ? 'This entry is on the public page.' : 'Published for the live directory. The public page still shows the reviewed roster.',
    notePending: live
      ? 'The public page shows an earlier version. Publish to show these changes.'
      : 'The live directory has an earlier version. Publish to include these changes.',
    noteUnpublished: live ? 'This entry is not on the public page.' : 'This entry is not published.',
    confirmPublish: (name: string, role: string) =>
      live
        ? `Publish ${name} as ${role} on the public leadership directory?`
        : `Publish ${name} as ${role} for the live directory? The public page keeps the reviewed roster until the live directory is released.`,
    confirmUnpublish: (name: string) =>
      live
        ? `Remove ${name} from the public leadership directory? The entry stays here for later.`
        : `Unpublish ${name}? The entry stays here for later and will not appear when the live directory is released.`,
    published: (withPhoto: boolean) =>
      live
        ? `Published${withPhoto ? ' with the photo' : ''}. The public leadership directory now shows this entry.`
        : `Published${withPhoto ? ' with the photo' : ''}. The public page still shows the reviewed roster; this entry${withPhoto ? ' and its photo' : ''} will appear when the live directory is released.`,
    unpublished: live ? 'Unpublished. The entry is no longer on the public page.' : 'Unpublished. It will not appear when the live directory is released.',
    replaced: 'Person replaced. The previous biography and photo were cleared; publish when the new entry is ready.',
  };
}
