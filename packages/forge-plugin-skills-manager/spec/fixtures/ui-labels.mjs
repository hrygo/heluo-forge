// 模型可见文案里的界面名称判据：英文名必须以「中文名」(英文名) 的形式出现，且两种名称都与客户端词条逐字一致。
import { readFile } from 'node:fs/promises';
import { UI_LOCATIONS } from '../../lib/ui-labels.js';

/** 工具定义里模型可见的全部文字：工具描述与各参数描述。 */
export const modelFacingText = tool => [
  tool.description,
  ...Object.values(tool.parameters?.properties ?? {}).map(property => property?.description ?? ''),
].filter(Boolean).join('\n');

const escapeRe = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 英文界面名没有以「中文名」(英文名) 形式出现的次数；模型可见文案里必须为 0。 */
export function bareEnglishLabels(text) {
  let count = 0;
  for (const { zh, en } of UI_LOCATIONS) {
    const occurrences = text.split(en).length - 1;
    const paired = (text.match(new RegExp(`「${zh}」\\(${escapeRe(en)}\\)`, 'gu')) ?? []).length;
    count += occurrences - paired;
  }
  return count;
}

/** 界面名称与客户端实际显示的词条不一致的位置；必须为空。 */
export async function labelMismatches() {
  const read = async name => readFile(new URL(`../../src/${name}`, import.meta.url), 'utf8');
  const [client, nacos, repositories, zh, en] = await Promise.all(
    ['client.ts', 'nacos-ui.ts', 'git-repos-ui.ts', '../locale/zh.json', '../locale/en.json'].map(read));
  const pair = (source, key) => [...source.matchAll(new RegExp(`"${escapeRe(key)}": "([^"]+)"`, 'gu'))].map(match => match[1]);
  const displayed = {
    page: [JSON.parse(zh).meta.title, JSON.parse(en).meta.title],
    global: pair(client, 'scope.user'),
    project: pair(client, 'scope.project'),
    discover: pair(nacos, 'scope.repositories'),
    repositories: pair(repositories, 'gitRepos.title'),
    trash: pair(client, 'scope.trash'),
  };
  return UI_LOCATIONS
    .filter(({ key, zh, en }) => {
      // 客户端每种语言各有一条词条；匹配不到两条同样算不一致，避免空匹配造成假通过。
      const shown = displayed[key];
      return shown.length !== 2 || shown[0] !== zh || shown[1] !== en;
    })
    .map(({ key }) => key);
}

/** 界面提示里出现的不存在的页签名（中文「本地技能页」及英文指向不存在页签的 "in local skills" / "or local skills"）的次数；必须为 0。 */
export async function nonExistentPageNames() {
  let count = 0;
  const banned = ['本地技能页', 'in local skills', 'or local skills'];
  for (const name of ['client.ts', 'nacos-ui.ts', 'git-repos-ui.ts']) {
    const source = await readFile(new URL(`../../src/${name}`, import.meta.url), 'utf8');
    for (const phrase of banned) count += source.split(phrase).length - 1;
  }
  return count;
}
