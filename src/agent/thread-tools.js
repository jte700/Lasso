import { readThread, THREAD_READS } from '../dependencies/thread-query.js';
import { AgentError } from './errors.js';

const string = { type: 'string' };
const common = { projectId: string, snapshotId: string, id: string, versionId: string };
const search = { path: string, text: string, kind: string, offset: { type: 'integer' }, limit: { type: 'integer', maximum: 100 } };
export const THREAD_TOOLS = Object.entries(THREAD_READS).map(([name, description]) => {
  const compare = name === 'compare_geometry_revisions';
  const list = name === 'query_digital_thread' || name === 'retrieve_audio_segment';
  return { name, description, inputSchema: { type: 'object',
    properties: { ...common, ...(compare ? { beforeSnapshotId: string, path: string } : {}),
      ...(list ? { ...search, atMs: { type: 'integer' } } : {}) },
    required: compare ? ['path', 'beforeSnapshotId'] : list ? [] : ['id'] },
  annotations: { readOnlyHint: true, openWorldHint: false } };
});

export function runThreadTool(engine, name, args) {
  const projects = engine.scope.projects().filter(project => project.available && project.snapshotId
    && (!args.projectId || project.id === args.projectId));
  if (!projects.length) throw new AgentError('not_found', 'No available indexed folder in scope.');
  if (projects.length !== 1) throw new AgentError('ambiguous', 'Specify projectId.',
    { projects: projects.map(({ id, name }) => ({ id, name })) });
  const [project] = projects;
  const view = engine.terminal.graph.digitalThread(project.id, {
    head: project.snapshotId, allows: engine.scope.pathFilter(project.id),
  });
  const result = readThread(view, name, args);
  return { ...result, indexedSnapshotId: project.snapshotId, lagging: project.lagging };
}
