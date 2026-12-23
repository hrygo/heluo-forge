/**
 * 总览域只读模型工具：`forge_workbench_todo_summary`。
 */
import { json, TOOL_OUTPUT, toolFailure } from '../../shared/tool-helpers.mjs';

export const OVERVIEW_TOOL_NAMES = Object.freeze([
  'forge_workbench_todo_summary',
]);

/**
 * 构造总览域只读工具定义。
 *
 * @param {{ getSummary: Function }} service
 */
export function buildOverviewTools(service) {
  return [
    {
      name: 'forge_workbench_todo_summary',
      description:
        'Read 5-tab pending workflow todos (oldFlow, newFlow, rmp, tmpFlow, itsm) and 3 progress boards (requirement, implementation, project) summary from workbench.',
      parameters: {
        type: 'object',
        properties: {
          reqView: { type: 'string', enum: ['manager', 'business'] },
          implView: { type: 'string', enum: ['responsible', 'participate', 'creator'] },
          projView: { type: 'string', enum: ['responsible', 'participant'] },
        },
        additionalProperties: false,
      },
      output: TOOL_OUTPUT,
      async execute(args) {
        try {
          const sum = await service.getSummary({
            reqView: args?.reqView ?? 'manager',
            implView: args?.implView ?? 'responsible',
            projView: args?.projView ?? 'responsible',
          });
          return json({
            ok: true,
            totalTodos: sum.todos.totalCount,
            todoCounts: Object.fromEntries(
              Object.entries(sum.todos.categories).map(([k, v]) => [k, { label: v.label, count: v.count, degraded: v.degraded }]),
            ),
            boards: {
              requirement: {
                view: sum.boards.requirement.view,
                progress: sum.boards.requirement.progress,
                inProgress: sum.boards.requirement.inProgress,
                errors: sum.boards.requirement.errors,
              },
              implementation: {
                view: sum.boards.implementation.view,
                release: sum.boards.implementation.release,
                story: sum.boards.implementation.story,
                errors: sum.boards.implementation.errors,
              },
              project: {
                view: sum.boards.project.view,
                progress: sum.boards.project.progress,
                errors: sum.boards.project.errors,
              },
            },
            partialErrors: sum.partialErrors,
          });
        } catch (err) {
          return toolFailure('forge_workbench_todo_summary', err);
        }
      },
    },
  ];
}
