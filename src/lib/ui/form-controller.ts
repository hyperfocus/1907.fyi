import { type FieldError, humanizeError, labelForField } from './errors';

export interface FormControllerOptions {
  form: HTMLElement;
  summary: HTMLElement;
  fieldMap: Record<string, string>;
  snapshot?: () => string;
  /** Revalidate current values; used before clearing field errors on edit. */
  revalidate?: () => FieldError[];
}

/**
 * Accessible inline validation, summary, and dirty tracking.
 * Values stay in the form controls; this controller only manages error chrome.
 * Does not steal keyboard focus or scroll when validation fails (summary links do).
 */
export class FormController {
  readonly form: HTMLElement;
  readonly summary: HTMLElement;
  readonly fieldMap: Record<string, string>;
  private readonly snapshot: (() => string) | undefined;
  private readonly revalidate: (() => FieldError[]) | undefined;
  private baseline = '';
  private errors = new Map<string, string>();

  constructor(options: FormControllerOptions) {
    this.form = options.form;
    this.summary = options.summary;
    this.fieldMap = options.fieldMap;
    this.snapshot = options.snapshot;
    this.revalidate = options.revalidate;
    this.baseline = this.snapshot?.() ?? '';
    this.summary.hidden = true;
    this.summary.setAttribute('role', 'alert');

    this.form.addEventListener('input', (event) => this.onEdit(event));
    this.form.addEventListener('change', (event) => this.onEdit(event));
  }

  markClean(): void {
    this.baseline = this.snapshot?.() ?? '';
  }

  isDirty(): boolean {
    if (!this.snapshot) return false;
    return this.snapshot() !== this.baseline;
  }

  clearErrors(): void {
    for (const field of [...this.errors.keys()]) this.clearFieldError(field);
    this.errors.clear();
    this.summary.hidden = true;
    this.summary.replaceChildren();
  }

  showFieldErrors(errors: FieldError[]): void {
    this.clearErrors();
    if (errors.length === 0) return;

    for (const error of errors) {
      this.errors.set(error.field, error.message);
      this.paintFieldError(error.field, error.message);
    }
    this.renderSummary(errors);
  }

  showFailure(error: unknown): void {
    const message = humanizeError(error);
    this.summary.replaceChildren();
    const paragraph = document.createElement('p');
    paragraph.className = 'form-summary-title';
    paragraph.textContent = message;
    this.summary.appendChild(paragraph);
    this.summary.hidden = false;
  }

  guardUnload(enabled = true): () => void {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!enabled || !this.isDirty()) return;
      event.preventDefault();
      Object.defineProperty(event, 'returnValue', { configurable: true, value: '' });
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }

  private onEdit(event: Event): void {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const id = target.id;
    if (!id) return;
    const field = Object.entries(this.fieldMap).find(([, controlId]) => controlId === id)?.[0];
    if (!field || !this.errors.has(field)) return;

    const remaining = this.revalidate?.() ?? [];
    const stillInvalid = remaining.find((item) => item.field === field);
    if (stillInvalid) {
      this.errors.set(field, stillInvalid.message);
      this.paintFieldError(field, stillInvalid.message);
      // Keep sibling errors; refresh messages for dependency changes.
      for (const item of remaining) {
        if (item.field === field) continue;
        if (this.errors.has(item.field)) {
          this.errors.set(item.field, item.message);
          this.paintFieldError(item.field, item.message);
        }
      }
      // Drop errors that revalidation no longer reports.
      for (const known of [...this.errors.keys()]) {
        if (!remaining.some((item) => item.field === known)) this.clearFieldError(known);
      }
      this.renderSummary(remaining.filter((item) => this.errors.has(item.field)));
      return;
    }

    this.clearFieldError(field);
    for (const item of remaining) {
      if (this.errors.has(item.field)) {
        this.errors.set(item.field, item.message);
        this.paintFieldError(item.field, item.message);
      }
    }
    for (const known of [...this.errors.keys()]) {
      if (!remaining.some((item) => item.field === known)) this.clearFieldError(known);
    }
    const next = [...this.errors.entries()].map(([name, message]) => ({ field: name, message }));
    if (next.length === 0) {
      this.summary.hidden = true;
      this.summary.replaceChildren();
    } else {
      this.renderSummary(next);
    }
  }

  private renderSummary(errors: FieldError[]): void {
    if (errors.length === 0) {
      this.summary.hidden = true;
      this.summary.replaceChildren();
      return;
    }
    const heading = document.createElement('p');
    heading.className = 'form-summary-title';
    heading.textContent =
      errors.length === 1 ? 'Please fix this item:' : `Please fix these ${errors.length} items:`;
    const list = document.createElement('ul');
    list.className = 'form-summary-list';
    for (const error of errors) {
      const item = document.createElement('li');
      const link = document.createElement('a');
      const controlId = this.fieldMap[error.field];
      link.href = controlId ? `#${controlId}` : '#';
      link.textContent = `${labelForField(error.field)}: ${error.message}`;
      link.addEventListener('click', (event) => {
        event.preventDefault();
        this.focusField(error.field);
      });
      item.appendChild(link);
      list.appendChild(item);
    }
    this.summary.replaceChildren(heading, list);
    this.summary.hidden = false;
  }

  private paintFieldError(field: string, message: string): void {
    const control = this.controlFor(field);
    if (!control) return;
    control.classList.add('field-invalid');
    control.setAttribute('aria-invalid', 'true');
    const describedBy = control.getAttribute('aria-describedby');
    const errorId = `${control.id}-error`;
    let errorNode = document.getElementById(errorId);
    if (!errorNode) {
      errorNode = document.createElement('p');
      errorNode.id = errorId;
      errorNode.className = 'field-error';
      control.insertAdjacentElement('afterend', errorNode);
    }
    errorNode.hidden = false;
    errorNode.textContent = message;
    const ids = new Set((describedBy ?? '').split(/\s+/).filter(Boolean));
    ids.add(errorId);
    control.setAttribute('aria-describedby', [...ids].join(' '));
  }

  private clearFieldError(field: string): void {
    this.errors.delete(field);
    const control = this.controlFor(field);
    if (!control) return;
    control.classList.remove('field-invalid');
    control.removeAttribute('aria-invalid');
    const errorId = `${control.id}-error`;
    const errorNode = document.getElementById(errorId);
    if (errorNode) {
      errorNode.textContent = '';
      errorNode.hidden = true;
    }
    const describedBy = control.getAttribute('aria-describedby');
    if (describedBy) {
      const next = describedBy
        .split(/\s+/)
        .filter((id) => id && id !== errorId)
        .join(' ');
      if (next) control.setAttribute('aria-describedby', next);
      else control.removeAttribute('aria-describedby');
    }
  }

  private focusField(field: string): void {
    const control = this.controlFor(field);
    if (!control) return;
    control.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if ('focus' in control && typeof control.focus === 'function') {
      control.focus({ preventScroll: true });
    }
  }

  private controlFor(field: string): HTMLElement | null {
    const id = this.fieldMap[field];
    if (!id) return null;
    return document.getElementById(id);
  }
}
