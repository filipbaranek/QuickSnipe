import { sendToBackground, type VaultReply } from '../../core/messages';
import {
  MIN_PASSWORD_LENGTH,
  type VaultError,
  type VaultStatus,
} from '../../storage/vault-service';
import { action, h } from '../shared/dom';

const ERRORS: Record<VaultError, string> = {
  exists: 'There is already a vault.',
  missing: 'There is no vault yet.',
  wrongPassword: 'Wrong password.',
  corrupt: 'The stored vault is damaged. Delete it and create a new one.',
  weakPassword: `The password needs at least ${MIN_PASSWORD_LENGTH} characters.`,
  invalid: 'The CVV must be 3 or 4 digits.',
};

const secret = (label: string, extra: Record<string, string> = {}) => {
  const input = h('input', { type: 'password', autocomplete: 'off', ...extra });
  return { input, el: h('label', { class: 'field' }, h('span', {}, label), input) };
};
type Secret = ReturnType<typeof secret>;

/** Reads the fields and clears them right away, so secrets don't stay in the page. */
const take = (...fields: Secret[]) =>
  fields.map((f) => {
    const v = f.input.value;
    f.input.value = '';
    return v;
  });
const check = (r: VaultReply) => {
  if (!r.ok) throw new Error(ERRORS[r.error]);
};

export function vaultBody(status: VaultStatus): Node[] {
  const password = secret('Master password');
  const cvv = secret('CVV', { inputmode: 'numeric', maxlength: '4' });

  if (status === 'empty') {
    const repeat = secret('Repeat the master password');
    return [
      h(
        'div',
        { class: 'vault-form' },
        password.el,
        repeat.el,
        cvv.el,
        action(
          'Create vault',
          async () => {
            const [pw = '', again, code = ''] = take(password, repeat, cvv);
            if (pw !== again) throw new Error('The passwords are different.');
            check(await sendToBackground('vault.create', { password: pw, secrets: { cvv: code } }));
          },
          { class: 'primary' },
        ),
        h('small', {}, 'Then switch on "Fill CVV from vault if asked" in the shop settings.'),
      ),
    ];
  }

  const destroy = action('Delete vault', async () => {
    if (confirm('Delete the encrypted CVV from this computer?')) {
      await sendToBackground('vault.destroy', {});
    }
  });
  if (status === 'locked') {
    return [
      h(
        'div',
        { class: 'vault-form' },
        h('p', {}, 'Locked. The CVV cannot be filled until you unlock it.'),
        password.el,
        h(
          'div',
          { class: 'row' },
          action(
            'Unlock',
            async () => {
              const [pw = ''] = take(password);
              check(await sendToBackground('vault.unlock', { password: pw }));
            },
            { class: 'primary' },
          ),
          destroy,
        ),
      ),
    ];
  }
  return [
    h(
      'div',
      { class: 'vault-form' },
      h('p', { class: 'ok' }, 'Unlocked until you lock it or close the browser.'),
      h(
        'div',
        { class: 'row' },
        action('Lock / forget secrets', () => sendToBackground('vault.lock', {}), {
          class: 'primary',
        }),
        destroy,
      ),
      h(
        'details',
        {},
        h('summary', {}, 'Change the CVV'),
        password.el,
        cvv.el,
        action('Save the new CVV', async () => {
          const [pw = '', code = ''] = take(password, cvv);
          check(await sendToBackground('vault.update', { password: pw, secrets: { cvv: code } }));
        }),
      ),
    ),
  ];
}
