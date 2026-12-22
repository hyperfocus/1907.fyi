import { isFirebaseConfigured } from '../lib/firebase/config';
import { signInWithGoogle, subscribeToAuthSession, type AuthSession } from '../lib/firebase/session';
import {
  VolunteerSkillsConflictError,
  VolunteerSkillsConsentError,
  VolunteerSkillsSharingConsentError,
  VolunteerSkillsUnconfirmedError,
  getVolunteerSkills,
  needsFreshConsent,
  newSkillsAttemptId,
  newSkillsProfileId,
  profileDiscoverable,
  saveVolunteerSkills,
  sharingNeedsRenewal,
  setVolunteerSkillsStatus,
  withdrawVolunteerSkills,
  type VolunteerSkillsRecord,
} from '../lib/firebase/volunteer-skills';
import { operationalMutationsAllowed } from '../lib/firebase/write-env';
import { createAccountScope } from '../lib/ui/account-scope';
import { humanizeError, type FieldError } from '../lib/ui/errors';
import { FormController } from '../lib/ui/form-controller';
import { notify } from '../lib/ui/notify';
import {
  DISCOVERY_CONSENT_VERSION,
  emptySkillsInput,
  participationLabels,
  sharingOn,
  skillLevels,
  skillsFieldMap,
  validateVolunteerSkills,
  type AvailabilityOption,
  type CommitmentOption,
  type ContactChannel,
  type ParticipationStatus,
  type SkillLevel,
  type SkillsServiceScope,
  type SkillsSharingChoices,
  type VolunteerSkillsInput,
} from '../lib/volunteers/skills';

type Step = 'checking' | 'signed-out' | 'error' | 'ready';

/**
 * A write whose outcome was not confirmed. Retrying the same change to the same profile and revision
 * reuses its attempt id (and, for a new profile, its profile id) so nothing is applied twice.
 */
interface PendingAttempt {
  id: string;
  key: string;
  profileId: string;
  revision: number;
}

let initialized = false;

export function initVolunteerSkills(): void {
  const root = document.querySelector<HTMLElement>('[data-volunteer-skills]');
  if (!root || !isFirebaseConfigured() || initialized) return;
  initialized = true;

  const q = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector);
  const form = q<HTMLFormElement>('[data-skills-form]')!;
  const summary = q('[data-skills-summary]')!;
  const status = q('[data-skills-status]');
  const steps = [...root.querySelectorAll<HTMLElement>('[data-skills-step]')];
  const participation = q('[data-skills-participation]');
  const stateLabel = q('[data-skills-state-label]');
  const stateHelp = q('[data-skills-state-help]');
  const pauseButton = q<HTMLButtonElement>('[data-skills-pause]');
  const resumeButton = q<HTMLButtonElement>('[data-skills-resume]');
  const withdrawButton = q<HTMLButtonElement>('[data-skills-withdraw]');
  const withdrawConfirm = q('[data-skills-withdraw-confirm]');
  const withdrawYes = q<HTMLButtonElement>('[data-skills-withdraw-yes]');
  const withdrawNo = q<HTMLButtonElement>('[data-skills-withdraw-no]');
  const conflict = q('[data-skills-conflict]');
  const conflictText = q('[data-skills-conflict-text]');
  const loadSaved = q<HTMLButtonElement>('[data-skills-load-saved]');
  const consentBlock = q('[data-skills-consent-block]');
  const consentBox = q<HTMLInputElement>('#skills-consent');
  const saveButton = q<HTMLButtonElement>('[data-skills-save]');
  const emailAddress = q('[data-skills-email-address]');
  const phoneWrap = q('[data-skills-phone-wrap]');
  const errorDetail = q('[data-skills-error-detail]');
  const shareNotice = q('[data-skills-share-notice]');
  const shareState = q('[data-skills-share-state]');
  const shareConsentBox = q<HTMLInputElement>('#skills-share-consent');

  const scope = createAccountScope({
    save: { button: saveButton, busy: 'Saving…' },
    pause: { button: pauseButton, busy: 'Pausing…' },
    resume: { button: resumeButton, busy: 'Resuming…' },
    withdraw: { button: withdrawYes, busy: 'Withdrawing…' },
    retry: { button: q<HTMLButtonElement>('[data-skills-retry]'), busy: 'Loading…' },
    reload: { button: loadSaved, busy: 'Loading…' },
    signIn: { button: q<HTMLButtonElement>('[data-skills-sign-in]'), busy: 'Signing in…' },
  });

  /** The record as last confirmed by the server for this account; null when there is none. */
  let record: VolunteerSkillsRecord | null = null;
  let accountEmail: string | null = null;
  let pendingSave: PendingAttempt | null = null;
  let pendingStatus: PendingAttempt | null = null;
  let conflictKind: VolunteerSkillsConflictError['kind'] | null = null;

  const setStatus = (text: string, isError = false) => {
    if (!status) return;
    status.textContent = text;
    status.classList.toggle('text-red-800', isError);
    status.classList.toggle('dark:text-red-200', isError);
  };

  const show = (step: Step) => {
    for (const node of steps) node.hidden = node.dataset.skillsStep !== step;
  };

  const boxes = (name: string) => [...form.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)];
  const checkedValues = (name: string) => boxes(name).filter((box) => box.checked).map((box) => box.value);
  const textValue = (name: string) => form.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${name}"]`)?.value ?? '';
  const setText = (name: string, value: string | null) => {
    const control = form.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${name}"]`);
    if (control) control.value = value ?? '';
  };
  const setBox = (name: string, checked: boolean) => {
    const box = form.querySelector<HTMLInputElement>(`input[name="${name}"]`);
    if (box) box.checked = checked;
  };

  const readForm = (): VolunteerSkillsInput => {
    const skills: Record<string, SkillLevel> = {};
    for (const id of checkedValues('skill')) {
      const level = form.querySelector<HTMLSelectElement>(`[data-skills-level="${id}"]`)?.value ?? 'unstated';
      skills[id] = (skillLevels as readonly string[]).includes(level) ? (level as SkillLevel) : 'unstated';
    }
    const scopeValue = form.querySelector<HTMLInputElement>('input[name="serviceScope"]:checked')?.value ?? '';
    const preferred = form.querySelector<HTMLSelectElement>('[name="preferredChannel"]')?.value ?? '';
    const phone = Boolean(form.querySelector<HTMLInputElement>('input[name="contactPhone"]')?.checked);
    return {
      skills,
      otherSkills: textValue('otherSkills'),
      experience: textValue('experience'),
      qualifications: textValue('qualifications'),
      activities: checkedValues('activity'),
      serviceScope: (scopeValue || null) as SkillsServiceScope | null,
      commitments: checkedValues('commitment') as CommitmentOption[],
      availability: checkedValues('availability') as AvailabilityOption[],
      availabilityNote: textValue('availabilityNote'),
      contact: {
        website: Boolean(form.querySelector<HTMLInputElement>('input[name="contactWebsite"]')?.checked),
        email: Boolean(form.querySelector<HTMLInputElement>('input[name="contactEmail"]')?.checked),
        phone,
        phoneNumber: phone ? textValue('phoneNumber') : null,
        preferredChannel: (preferred || null) as ContactChannel | null,
      },
      sharing: {
        lodge: Boolean(form.querySelector<HTMLInputElement>('input[name="shareLodge"]')?.checked),
        community: Boolean(form.querySelector<HTMLInputElement>('input[name="shareCommunity"]')?.checked),
      },
    };
  };

  /** Turning search on, widening it, or carrying an agreement to an earlier notice needs the separate box. */
  const sharingConsentNeeded = (choices: SkillsSharingChoices): boolean => {
    if (!sharingOn(choices)) return false;
    const stored = record?.profile;
    if (!stored || stored.sharingVersion !== DISCOVERY_CONSENT_VERSION) return true;
    return (choices.lodge && !stored.sharing.lodge) || (choices.community && !stored.sharing.community);
  };

  const paintSharing = () => {
    const choices = readForm().sharing;
    const needed = sharingConsentNeeded(choices);
    if (shareNotice) shareNotice.hidden = !needed;
    if (!needed && shareConsentBox) shareConsentBox.checked = false;
    if (!shareState) return;
    if (!record || !sharingOn(record.profile.sharing)) {
      shareState.textContent = 'Organizer search is off. Nobody else can find your profile.';
    } else if (sharingNeedsRenewal(record)) {
      shareState.textContent = 'Organizer search is off until you agree to the updated notice below.';
    } else if (profileDiscoverable(record)) {
      const kinds = [record.profile.sharing.lodge && 'lodge', record.profile.sharing.community && 'community service']
        .filter(Boolean)
        .join(' and ');
      shareState.textContent = `Organizer search is on for ${kinds} opportunities.`;
    } else {
      shareState.textContent =
        record.profile.status === 'paused'
          ? 'Organizer search is chosen, but nobody can find you while your profile is paused.'
          : 'Organizer search is chosen, but nobody can find you until “On this website” is checked under contact.';
    }
  };

  /** Level selects appear only beside checked skills; each category shows how many are chosen. */
  const syncChrome = () => {
    for (const box of boxes('skill')) {
      const wrap = box.closest('li')?.querySelector<HTMLElement>('[data-skills-level-wrap]');
      if (wrap) wrap.hidden = !box.checked;
    }
    for (const category of root.querySelectorAll<HTMLElement>('[data-skills-category]')) {
      const count = category.querySelectorAll('input[name="skill"]:checked').length;
      const label = category.querySelector('[data-skills-category-count]');
      if (label) label.textContent = count ? `${count} chosen` : '';
    }
    if (phoneWrap) phoneWrap.hidden = !form.querySelector<HTMLInputElement>('input[name="contactPhone"]')?.checked;
  };

  const paintForm = (value: VolunteerSkillsInput) => {
    form.reset();
    for (const box of boxes('skill')) {
      box.checked = box.value in value.skills;
      const select = form.querySelector<HTMLSelectElement>(`[data-skills-level="${box.value}"]`);
      if (select) select.value = value.skills[box.value] ?? 'unstated';
    }
    setText('otherSkills', value.otherSkills);
    setText('experience', value.experience);
    setText('qualifications', value.qualifications);
    for (const box of boxes('activity')) box.checked = value.activities.includes(box.value);
    for (const radio of boxes('serviceScope')) radio.checked = radio.value === (value.serviceScope ?? '');
    for (const box of boxes('commitment')) box.checked = value.commitments.includes(box.value as CommitmentOption);
    for (const box of boxes('availability')) box.checked = value.availability.includes(box.value as AvailabilityOption);
    setText('availabilityNote', value.availabilityNote);
    setBox('contactWebsite', value.contact.website);
    setBox('contactEmail', value.contact.email);
    setBox('contactPhone', value.contact.phone);
    setText('phoneNumber', value.contact.phoneNumber);
    const preferred = form.querySelector<HTMLSelectElement>('[name="preferredChannel"]');
    if (preferred) preferred.value = value.contact.preferredChannel ?? '';
    setBox('shareLodge', value.sharing.lodge);
    setBox('shareCommunity', value.sharing.community);
    // Sections with saved answers open, so a returning member sees what is stored.
    for (const section of root.querySelectorAll<HTMLDetailsElement>('[data-skills-category]')) {
      section.open = Boolean(section.querySelector('input[name="skill"]:checked'));
    }
    const sections: Record<string, boolean> = {
      experience: Boolean(value.experience || value.qualifications),
      preferences: Boolean(value.activities.length || value.serviceScope || value.commitments.length),
      availability: Boolean(value.availability.length || value.availabilityNote),
    };
    for (const section of root.querySelectorAll<HTMLDetailsElement>('[data-skills-section]')) {
      section.open = sections[section.dataset.skillsSection ?? ''] ?? false;
    }
    syncChrome();
  };

  const formKey = () => JSON.stringify(readForm());
  const hasEmail = () => Boolean(accountEmail);
  const validationErrors = (): FieldError[] => {
    const checked = validateVolunteerSkills(readForm(), { hasEmail: hasEmail() });
    const errors = checked.ok ? [] : [...checked.errors];
    if (needsFreshConsent(record) && consentBox && !consentBox.checked) {
      errors.push({ field: 'skillConsent', message: 'Check the box to agree before sharing your skills.' });
    }
    if (sharingConsentNeeded(readForm().sharing) && !shareConsentBox?.checked) {
      errors.push({
        field: 'skillShareConsent',
        message: 'To let organizers find you, read the organizer search notice and check its box, or uncheck organizer search.',
      });
    }
    return errors;
  };
  const formUi = new FormController({
    form,
    summary,
    fieldMap: skillsFieldMap,
    snapshot: () => `${formKey()}|${consentBox?.checked ? 1 : 0}|${shareConsentBox?.checked ? 1 : 0}`,
    revalidate: validationErrors,
  });
  formUi.guardUnload(true);

  const paintParticipation = () => {
    const state: ParticipationStatus | 'none' = record ? record.profile.status : 'none';
    if (participation) participation.hidden = !record;
    if (stateLabel) stateLabel.textContent = participationLabels[state];
    if (stateHelp) {
      stateHelp.textContent =
        state === 'paused'
          ? 'Your profile is saved but paused. Resume when you are ready to be considered again.'
          : 'Your profile is saved and private. Pause it any time you are not available.';
    }
    if (pauseButton) pauseButton.hidden = state !== 'active';
    if (resumeButton) resumeButton.hidden = state !== 'paused';
    if (withdrawConfirm) withdrawConfirm.hidden = true;
    const consent = needsFreshConsent(record);
    if (consentBlock) consentBlock.hidden = !consent;
    if (consentBox) consentBox.checked = false;
    if (shareConsentBox) shareConsentBox.checked = false;
    if (saveButton) saveButton.textContent = record ? 'Save changes' : 'Share my skills';
    paintSharing();
  };

  const applyRecord = (next: VolunteerSkillsRecord | null) => {
    record = next;
    conflictKind = null;
    if (conflict) conflict.hidden = true;
    formUi.clearErrors();
    paintForm(next ? { ...next.profile, contact: next.contact } : emptySkillsInput());
    paintParticipation();
    formUi.markClean();
  };

  const resetPrivate = () => {
    record = null;
    accountEmail = null;
    pendingSave = null;
    pendingStatus = null;
    conflictKind = null;
    if (emailAddress) emailAddress.textContent = '';
    if (conflict) conflict.hidden = true;
    if (errorDetail) errorDetail.textContent = '';
    formUi.clearErrors();
    paintForm(emptySkillsInput());
    paintParticipation();
    formUi.markClean();
  };

  const writesAllowed = () => {
    if (operationalMutationsAllowed()) return true;
    setStatus('Saving is turned off on preview sites. Nothing was changed.', true);
    return false;
  };

  const load = async (token: number, uid: string) => {
    show('checking');
    setStatus('');
    try {
      const loaded = await getVolunteerSkills(uid);
      if (!scope.current(token, uid)) return;
      applyRecord(loaded);
      show('ready');
      q('[data-skills-preview-note]')!.hidden = operationalMutationsAllowed();
    } catch (error) {
      if (!scope.current(token, uid)) return;
      // A failed read is not “no profile”: the form stays hidden so nothing can be created over it.
      if (errorDetail) errorDetail.textContent = humanizeError(error);
      show('error');
    }
  };

  const showConflict = (error: VolunteerSkillsConflictError) => {
    conflictKind = error.kind;
    if (conflictText) conflictText.textContent = error.message;
    if (loadSaved) loadSaved.textContent = error.kind === 'removed' ? 'Keep my entries as a new profile' : 'Load the saved version';
    if (conflict) conflict.hidden = false;
    setStatus('Nothing was saved.', true);
  };

  /** After a withdrawal elsewhere, the entries stay and can be saved as a new profile with fresh consent. */
  const keepEntriesAsNew = () => {
    record = null;
    pendingSave = null;
    pendingStatus = null;
    conflictKind = null;
    if (conflict) conflict.hidden = true;
    paintParticipation();
    setStatus('Your entries are kept. Agree below and choose Share my skills to save them as a new profile.');
  };

  const save = () => {
    const uid = scope.uid;
    const token = scope.epoch;
    if (!uid) return;
    void scope.action('save')?.run(async () => {
      if (!scope.current(token, uid) || !writesAllowed()) return;
      const errors = validationErrors();
      if (errors.length) {
        formUi.showFieldErrors(errors);
        setStatus('Nothing was saved. Please fix the items listed above.', true);
        return;
      }
      const checked = validateVolunteerSkills(readForm(), { hasEmail: hasEmail() });
      if (!checked.ok) return;
      const consent = Boolean(consentBox?.checked);
      const sharingConsent = sharingConsentNeeded(checked.value.sharing) && Boolean(shareConsentBox?.checked);
      const key = JSON.stringify({ input: checked.value, consent, sharingConsent });
      const revision = record?.profile.revision ?? 0;
      const reuse =
        pendingSave && pendingSave.key === key && pendingSave.revision === revision &&
        (!record || pendingSave.profileId === record.profile.profileId);
      const attempt: PendingAttempt = reuse
        ? pendingSave!
        : { id: newSkillsAttemptId(), key, revision, profileId: record?.profile.profileId ?? newSkillsProfileId() };
      pendingSave = attempt;
      const isNew = !record;
      setStatus('Saving…');
      try {
        const saved = await saveVolunteerSkills(uid, {
          input: checked.value,
          profileId: attempt.profileId,
          expectedRevision: revision,
          attemptId: attempt.id,
          consent,
          sharingConsent,
        });
        if (!scope.current(token, uid)) return;
        pendingSave = null;
        applyRecord(saved);
        const findable = profileDiscoverable(saved) ? ' Authorized organizers can now find you for the opportunities you chose.' : '';
        const message = isNew
          ? profileDiscoverable(saved)
            ? `Saved. Your skills profile is active.${findable}`
            : 'Saved. Your skills profile is active and private to you.'
          : saved.profile.status === 'paused'
            ? 'Saved. Your profile is still paused.'
            : `Saved. Your changes are stored.${findable}`;
        setStatus(message);
        notify(message, 'success');
      } catch (error) {
        if (!scope.current(token, uid)) return;
        if (error instanceof VolunteerSkillsConflictError) {
          pendingSave = null;
          showConflict(error);
          return;
        }
        if (error instanceof VolunteerSkillsConsentError) {
          pendingSave = null;
          if (consentBlock) consentBlock.hidden = false;
          formUi.showFieldErrors([{ field: 'skillConsent', message: error.message }]);
          setStatus('Nothing was saved.', true);
          return;
        }
        if (error instanceof VolunteerSkillsSharingConsentError) {
          pendingSave = null;
          if (shareNotice) shareNotice.hidden = false;
          formUi.showFieldErrors([{ field: 'skillShareConsent', message: error.message }]);
          setStatus('Nothing was saved.', true);
          return;
        }
        if (!(error instanceof VolunteerSkillsUnconfirmedError)) pendingSave = null;
        formUi.showFailure(error);
        setStatus(
          error instanceof VolunteerSkillsUnconfirmedError ? error.message : `Nothing was saved. ${humanizeError(error)}`,
          true,
        );
      }
    });
  };

  const changeStatus = (next: ParticipationStatus) => {
    const uid = scope.uid;
    const token = scope.epoch;
    if (!uid || !record) return;
    void scope.action(next === 'paused' ? 'pause' : 'resume')?.run(async () => {
      if (!scope.current(token, uid) || !record || !writesAllowed()) return;
      if (formUi.isDirty()) {
        setStatus('Save or undo your edits first, then change your participation.', true);
        return;
      }
      const { revision, profileId } = record.profile;
      const key = next;
      const attempt: PendingAttempt =
        pendingStatus && pendingStatus.key === key && pendingStatus.revision === revision && pendingStatus.profileId === profileId
          ? pendingStatus
          : { id: newSkillsAttemptId(), key, revision, profileId };
      pendingStatus = attempt;
      try {
        const saved = await setVolunteerSkillsStatus(uid, { status: next, profileId, expectedRevision: revision, attemptId: attempt.id });
        if (!scope.current(token, uid)) return;
        pendingStatus = null;
        applyRecord(saved);
        const message =
          next === 'paused'
            ? 'Paused. Your profile is kept but you will not be considered until you resume. Your sign-ups are unchanged.'
            : 'Resumed. Your skills profile is active again.';
        setStatus(message);
        notify(message, 'success');
      } catch (error) {
        if (!scope.current(token, uid)) return;
        if (error instanceof VolunteerSkillsConflictError) {
          pendingStatus = null;
          showConflict(error);
          return;
        }
        if (error instanceof VolunteerSkillsConsentError) {
          pendingStatus = null;
          if (consentBlock) consentBlock.hidden = false;
          setStatus('The privacy notice has changed. Check the agreement box and choose Save changes to resume.', true);
          return;
        }
        if (!(error instanceof VolunteerSkillsUnconfirmedError)) pendingStatus = null;
        setStatus(error instanceof VolunteerSkillsUnconfirmedError ? error.message : `Nothing was changed. ${humanizeError(error)}`, true);
      }
    });
  };

  const withdraw = () => {
    const uid = scope.uid;
    const token = scope.epoch;
    if (!uid) return;
    void scope.action('withdraw')?.run(async () => {
      if (!scope.current(token, uid) || !record || !writesAllowed()) return;
      try {
        const outcome = await withdrawVolunteerSkills(uid, record.profile.profileId);
        if (!scope.current(token, uid)) return;
        pendingSave = null;
        pendingStatus = null;
        if (outcome === 'replaced') {
          // The profile this page showed is gone; a newer one was saved elsewhere and was left alone.
          await load(token, uid);
          if (!scope.current(token, uid)) return;
          setStatus(
            'This profile had already been withdrawn. A newer skills profile was saved in another window or on another device; it was not changed and is shown below.',
            true,
          );
          return;
        }
        applyRecord(null);
        const message =
          'Withdrawn. Your skills profile and contact choices were deleted. Your volunteer sign-ups and committee requests were not changed.';
        setStatus(message);
        notify(message, 'success');
      } catch (error) {
        if (!scope.current(token, uid)) return;
        setStatus(
          error instanceof VolunteerSkillsUnconfirmedError ? error.message : `Nothing was deleted. ${humanizeError(error)}`,
          true,
        );
      }
    });
  };

  form.addEventListener('change', () => {
    syncChrome();
    paintSharing();
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    save();
  });
  pauseButton?.addEventListener('click', () => changeStatus('paused'));
  resumeButton?.addEventListener('click', () => changeStatus('active'));
  withdrawButton?.addEventListener('click', () => {
    if (!withdrawConfirm) return;
    withdrawConfirm.hidden = false;
    withdrawConfirm.focus();
  });
  withdrawNo?.addEventListener('click', () => {
    if (withdrawConfirm) withdrawConfirm.hidden = true;
    withdrawButton?.focus();
  });
  withdrawYes?.addEventListener('click', withdraw);
  q('[data-skills-retry]')?.addEventListener('click', () => {
    const uid = scope.uid;
    const token = scope.epoch;
    if (uid) void scope.action('retry')?.run(() => load(token, uid));
  });
  loadSaved?.addEventListener('click', () => {
    const uid = scope.uid;
    const token = scope.epoch;
    if (!uid) return;
    if (conflictKind === 'removed') {
      keepEntriesAsNew();
      return;
    }
    conflictKind = null;
    void scope.action('reload')?.run(() => load(token, uid));
  });
  q('[data-skills-sign-in]')?.addEventListener('click', () => {
    void scope.action('signIn')?.run(() => signInWithGoogle().catch((error: unknown) => setStatus(humanizeError(error), true)));
  });

  const showWithoutAccount = (session: AuthSession) => {
    if (session.status === 'error') {
      setStatus(session.error ?? 'Your website account could not be loaded. Sign in again.', true);
      show('signed-out');
      return;
    }
    setStatus('');
    show(session.status === 'initializing' || session.user ? 'checking' : 'signed-out');
  };

  subscribeToAuthSession((session: AuthSession) => {
    if (!scope.update(session)) {
      if (!scope.uid) showWithoutAccount(session);
      return;
    }
    // Sign-out, an account switch or a lost profile: clear everything private at once.
    resetPrivate();
    const uid = scope.uid;
    if (!uid) {
      showWithoutAccount(session);
      return;
    }
    accountEmail = session.profile?.email || session.user?.email || null;
    if (emailAddress) emailAddress.textContent = accountEmail ? ` (${accountEmail})` : '';
    void load(scope.epoch, uid);
  });
}
