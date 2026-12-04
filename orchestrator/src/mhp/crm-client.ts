/** Shared pipeline enhancement. The server-rendered forms also work on their own. */
export const CRM_PIPELINE_CLIENT_SOURCE = `(() => {
  const page = document.querySelector('[data-crm-page="pipeline"]');
  const content = page?.querySelector('[data-crm-pipeline-content]');
  const feedback = page?.querySelector('[data-crm-pipeline-feedback]');
  if (!content || !feedback || !window.fetch) return;

  const cardSelector = '.crm-opportunity[data-opportunity-id]';
  const stageSelector = '.crm-stage-column[data-stage-id]';
  const element = target => target instanceof Element ? target : null;
  const board = () => content.querySelector('.crm-board');
  const help = () => { const hint = content.querySelector('.crm-drag-help'); if (hint) hint.hidden = !content.querySelector(cardSelector + '[draggable="true"]'); };
  let dragging = null;
  let dropTarget = null;
  let saving = false;
  let timer;
  help();

  function announce(message, error = false) {
    clearTimeout(timer);
    feedback.classList.toggle('is-error', error);
    feedback.textContent = message;
    if (!error && !saving) timer = setTimeout(() => { feedback.textContent = ''; }, 4500);
  }

  function clearDrag() {
    dragging?.classList.remove('mhp-dragging');
    dropTarget?.classList.remove('mhp-drop-target');
    dragging = dropTarget = null;
  }

  function dropStage(target) {
    const stage = element(target)?.closest(stageSelector);
    if (!dragging || !stage || stage === dragging.closest(stageSelector)) return null;
    return [...dragging.querySelectorAll('.crm-move-form option')].some(option => option.value === stage.dataset.stageId) ? stage : null;
  }

  content.addEventListener('click', event => {
    const target = element(event.target);
    const card = target?.closest('.mhp-investor-card,.mhp-marketing-card');
    if (!event.defaultPrevented && card?.dataset.contactHref && !target.closest('a,details,button,input,select,textarea,label,form') && !window.getSelection()?.toString()) {
      location.assign(card.dataset.contactHref);
    }
  });
  content.addEventListener('keydown', event => {
    const target = element(event.target);
    if ((event.key === 'Enter' || event.key === ' ') && target?.matches('.mhp-investor-card,.mhp-marketing-card')) {
      event.preventDefault();
      location.assign(target.dataset.contactHref);
    }
  });
  content.addEventListener('dragstart', event => {
    const target = element(event.target);
    const card = target?.closest(cardSelector + '[draggable="true"]');
    if (!card) return;
    if (saving || target.closest('a,details,form') || !event.dataTransfer) { event.preventDefault(); return; }
    dragging = card;
    card.classList.add('mhp-dragging');
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', card.dataset.opportunityId);
  });
  content.addEventListener('dragover', event => {
    if (!dragging || saving) return;
    const stage = dropStage(event.target);
    if (stage !== dropTarget) {
      dropTarget?.classList.remove('mhp-drop-target');
      dropTarget = stage;
      dropTarget?.classList.add('mhp-drop-target');
    }
    const currentBoard = board();
    const bounds = currentBoard.getBoundingClientRect();
    if (event.clientX >= bounds.left && event.clientX < bounds.left + 32) currentBoard.scrollLeft -= 14;
    if (event.clientX <= bounds.right && event.clientX > bounds.right - 32) currentBoard.scrollLeft += 14;
    if (dropTarget) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; }
  });
  content.addEventListener('drop', event => {
    const stage = dropStage(event.target);
    const card = dragging;
    const matches = card && event.dataTransfer?.getData('text/plain') === card.dataset.opportunityId;
    clearDrag();
    if (!stage || !matches || saving) return;
    event.preventDefault();
    const form = card.querySelector('.crm-move-form');
    const submit = form.querySelector('button[type="submit"]');
    form.elements.target_stage_id.value = stage.dataset.stageId;
    form.requestSubmit(submit);
  });
  content.addEventListener('dragend', clearDrag);

  function draftsExcept(savedForm) {
    return [...content.querySelectorAll('.crm-card-activity-form')].flatMap(form => {
      if (form === savedForm) return [];
      const fields = [...form.querySelectorAll('input:not([type="hidden"]),select,textarea')];
      if (!fields.some(field => field.value !== (field instanceof HTMLSelectElement ? field.options[0]?.value : field.defaultValue))) return [];
      return [{ action: form.getAttribute('action'), open: form.parentElement.open, fields: fields.map(field => [field.name, field.value]) }];
    });
  }

  content.addEventListener('submit', async event => {
    const form = element(event.target);
    if (!form?.matches('.crm-move-form,.crm-card-activity-form') || event.defaultPrevented) return;
    event.preventDefault();
    if (saving) return;
    const card = form.closest(cardSelector);
    const stageId = form.elements.target_stage_id?.value;
    const stage = [...content.querySelectorAll(stageSelector)].find(item => item.dataset.stageId === stageId);
    if (['won', 'lost', 'closed'].includes(stage?.dataset.stageType) && !window.confirm('Move this deal to ' + stage.querySelector('h2').textContent + '?')) return;

    saving = true;
    card.classList.add('is-saving');
    const formData = new URLSearchParams(new FormData(form));
    const submit = form.querySelector('button[type="submit"]');
    submit.disabled = true;
    announce(stageId ? 'Moving deal…' : 'Saving…');
    let message;
    let failed = false;
    try {
      const response = await fetch(form.action, { method: 'POST', body: formData, credentials: 'same-origin' });
      const returned = new DOMParser().parseFromString(await response.text(), 'text/html');
      const nextPage = returned.querySelector('[data-crm-page="pipeline"]');
      const next = nextPage?.querySelector('[data-crm-pipeline-content]');
      const notice = next?.querySelector('.crm-notice');
      if (!response.ok) {
        const heading = returned.querySelector('main h1');
        const detail = heading?.parentElement.querySelector('p')?.textContent.trim();
        throw new Error(detail || heading?.textContent.trim() || 'The CRM could not save this change.');
      }
      if (!next || !notice || nextPage.dataset.crmWorkspace !== page.dataset.crmWorkspace) {
        throw new Error('Could not confirm the change. Check your sign-in and refresh the pipeline.');
      }
      failed = notice.matches('.conflict,.error');
      message = notice.querySelector('strong').textContent;
      if (failed) message += '. ' + notice.querySelector('p').textContent;
      notice.remove();
      const drafts = draftsExcept(failed ? null : form);
      const left = board().scrollLeft;
      const top = window.scrollY;
      const focus = card.contains(document.activeElement);
      const id = card.dataset.opportunityId;
      content.replaceChildren(...next.childNodes);
      for (const draft of drafts) {
        const replacement = [...content.querySelectorAll('.crm-card-activity-form')].find(item => item.getAttribute('action') === draft.action);
        if (!replacement) continue;
        for (const [name, value] of draft.fields) replacement.elements[name].value = value;
        replacement.parentElement.open = draft.open;
      }
      const currentBoard = board();
      const freshCard = [...content.querySelectorAll(cardSelector)].find(item => item.dataset.opportunityId === id);
      if (focus) (freshCard?.querySelector('.crm-contact-name') || currentBoard)?.focus({ preventScroll: true });
      if (currentBoard) currentBoard.scrollLeft = left;
      window.scrollTo({ top, behavior: 'instant' });
      help();
    } catch (error) {
      failed = true;
      message = error.message || 'Could not confirm the change. Try the same action again.';
    } finally {
      saving = false;
      card.classList.remove('is-saving');
      submit.disabled = false;
      announce(message, failed);
    }
  });
})();`;
