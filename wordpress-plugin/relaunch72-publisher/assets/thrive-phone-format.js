(function () {
	'use strict';

	const config = window.r72pubPhoneFormat;
	if (!config || !config.elementId || !config.fieldName) {
		return;
	}

	function format(form) {
		if (!form || form.closest('.thrv_lead_generation')?.id !== config.elementId) {
			return;
		}
		const input = form.elements.namedItem(config.fieldName);
		if (!(input instanceof HTMLInputElement) || input.disabled || input.value.length > 80) {
			return;
		}

		let phone = input.value.normalize('NFKC').replace(/[\s().\-‐‑‒–—−]/gu, '');
		if (/^0[1-9]\d{9}$/.test(phone)) {
			phone = '+44' + phone.slice(1);
		} else if (phone.startsWith('00')) {
			phone = '+' + phone.slice(2);
		}
		// Remove the UK trunk prefix sometimes pasted after the country code.
		phone = phone.replace(/^\+440([1-9]\d{9})$/, '+44$1');
		if (/^\+[1-9]\d{6,14}$/.test(phone)) {
			input.value = phone;
		}
	}

	// Thrive's Apply link can read the fields before a native submit event.
	document.addEventListener('click', function (event) {
		const target = event.target instanceof Element ? event.target : null;
		const control = target?.closest('.tve-form-button-submit, button[type="submit"], input[type="submit"]');
		if (control) {
			format(control.closest('form'));
		}
	}, true);

	document.addEventListener('keydown', function (event) {
		if (event.key === 'Enter' && !event.isComposing && event.target instanceof HTMLInputElement) {
			format(event.target.form);
		}
	}, true);

	document.addEventListener('submit', function (event) {
		if (event.target instanceof HTMLFormElement) {
			format(event.target);
		}
	}, true);
}());
