/**
 * Test double for gcloud. State lives in FAKE_CLOUD_STATE as JSON, and every call is appended to state.calls.
 * It models only what the notification setup script, deploy step, and exposure guard use.
 */
import { readFileSync, writeFileSync } from 'node:fs';

const file = process.env.FAKE_CLOUD_STATE;
const args = process.argv.slice(2);
const state = JSON.parse(readFileSync(file, 'utf8'));
state.calls.push(args.join(' '));

/** @param {string} name */
const option = (name) => {
  const inline = args.find((arg) => arg.startsWith(`--${name}=`));
  if (inline) return inline.slice(name.length + 3);
  const index = args.indexOf(`--${name}`);
  return index === -1 ? undefined : args[index + 1];
};
const starts = (/** @type {string} */ prefix) => args.join(' ').startsWith(prefix);

function finish(output = '', code = 0) {
  writeFileSync(file, JSON.stringify(state));
  if (output) process.stdout.write(`${output}\n`);
  process.exit(code);
}

/** @param {any} value */
function print(value) {
  const field = /^value\((.+)\)$/.exec(option('format') ?? '')?.[1];
  if (!field) finish(JSON.stringify(value));
  finish(String(field.split('.').reduce((current, key) => current?.[key], value) ?? ''));
}

/** @param {any} service @param {string[]} changes @param {{ image?: string, traffic: boolean }} options */
function addRevision(service, changes, { image, traffic }) {
  const name = service.metadata.name;
  const spec = structuredClone(service.spec.template.spec);
  const container = spec.containers[0];
  for (const change of changes) {
    const [key, ...value] = change.split('=');
    container.env = [...container.env.filter((/** @type {any} */ item) => item.name !== key), { name: key, value: value.join('=') }];
  }
  if (image) container.image = image;
  Object.assign(container, state.nextRevision?.[name] ?? {});
  if (state.nextMode?.[name]) {
    container.env = container.env.map((/** @type {any} */ item) =>
      item.name === 'NOTIFICATIONS_HTTP_MODE' ? { ...item, value: state.nextMode[name] } : item,
    );
  }
  const revision = `${name}-${String(Object.keys(state.revisions).length + 1).padStart(5, '0')}-new`;
  const digest = state.nextDigest?.[name] ?? state.images[container.image.split(':').at(-1)] ?? container.image.split('@')[1];
  service.spec.template.spec = spec;
  state.revisions[revision] = {
    metadata: { name: revision, labels: { 'serving.knative.dev/service': name } },
    spec: structuredClone(spec),
    status: { imageDigest: `${container.image.split(/[:@]/)[0]}@${digest}`, conditions: [{ type: 'Ready', status: 'True' }] },
  };
  const previous = service.status.latestReadyRevisionName;
  service.status.latestCreatedRevisionName = revision;
  service.status.latestReadyRevisionName = revision;
  if (traffic) route(service, { revisionName: revision, percent: 100, latestRevision: true });
  else route(service, { revisionName: service.status.traffic[0]?.revisionName ?? previous, percent: 100 });
}

/** @param {any} service @param {any} entry */
function route(service, entry) {
  service.status.traffic = [entry];
  service.spec.traffic = [entry.latestRevision ? { latestRevision: true, percent: 100 } : { ...entry }];
}

const envChanges = () => (option('update-env-vars') ?? '').split(',').filter(Boolean);

if (starts('auth print-')) finish('fake-token');
if (starts('projects describe')) finish('314903008502');
if (starts('run services list')) {
  if (state.listFails) finish('', 1);
  const name = (option('filter') ?? '').split('=')[1];
  finish(state.services[name] ? name : '');
}
if (starts('run services describe')) {
  const service = state.services[args[3]];
  if (!service) finish('', 1);
  print(service);
}
if (starts('run revisions describe')) {
  const revision = state.revisions[args[3]];
  if (!revision) finish('', 1);
  print(revision);
}
if (starts('run services get-iam-policy')) print(state.policies[args[3]] ?? { bindings: [] });
if (starts('run services add-iam-policy-binding')) {
  const policy = (state.policies[args[3]] ??= { bindings: [] });
  const member = option('member');
  let binding = policy.bindings.find((/** @type {any} */ item) => item.role === option('role'));
  if (!binding) policy.bindings.push((binding = { role: option('role'), members: [] }));
  if (!binding.members.includes(member)) binding.members.push(member);
  if (member === 'allUsers' && state.exposeProcessorOnGrant) {
    state.policies.notifications.bindings.push({ role: 'roles/run.invoker', members: ['allUsers'] });
  }
  finish();
}
if (starts('run services remove-iam-policy-binding')) {
  for (const binding of state.policies[args[3]].bindings) {
    if (binding.role === option('role')) binding.members = binding.members.filter((/** @type {string} */ item) => item !== option('member'));
  }
  finish();
}
if (starts('run deploy')) {
  const name = args[2];
  const image = option('image');
  const created = !state.services[name];
  if (created && args.includes('--no-traffic')) finish('', 1);
  const service = (state.services[name] ??= {
    metadata: { name, uid: `uid-${name}`, generation: 1, annotations: {} },
    spec: { traffic: [], template: { spec: { serviceAccountName: option('service-account'), containers: [{ image, env: [] }] } } },
    status: { observedGeneration: 1, url: `https://${name}-fake-uc.a.run.app`, traffic: [], conditions: [{ type: 'Ready', status: 'True' }] },
  });
  // The platform would leave a new service without --no-allow-unauthenticated in an unknown state.
  if (created) state.policies[name] = { bindings: args.includes('--no-allow-unauthenticated') ? [] : [{ role: 'roles/run.invoker', members: ['allUsers'] }] };
  addRevision(service, envChanges(), { image, traffic: !args.includes('--no-traffic') });
  finish();
}
if (starts('run services update-traffic')) {
  const service = state.services[args[3]];
  if (!args.includes('--to-latest')) finish('', 1);
  route(service, { revisionName: service.status.latestReadyRevisionName, percent: 100, latestRevision: true });
  finish();
}
if (starts('run services update')) {
  const service = state.services[args[3]];
  addRevision(service, envChanges(), { traffic: service.spec.traffic[0]?.latestRevision === true });
  finish();
}
finish();
