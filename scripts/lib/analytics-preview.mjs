// Compile the dashboard component directly for server-rendered tests and local previews.
import { readFileSync } from 'node:fs';
import { parse, compileScript } from '@vue/compiler-sfc';

const source = readFileSync(new URL('../../src/components/InstructorAnalytics.vue', import.meta.url), 'utf8');
const { descriptor } = parse(source, { filename: 'InstructorAnalytics.vue' });
const component = compileScript(descriptor, { id: 'analytics-preview', inlineTemplate: true });
const code = component.content.replace(/from ['"](vue|@lucide\/vue)['"]/g,
  (_, name) => 'from ' + JSON.stringify(import.meta.resolve(name)));
export const InstructorAnalytics = (await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))).default;
export const analyticsCss = descriptor.styles[0].content;
