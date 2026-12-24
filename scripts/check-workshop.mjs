import { access, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const errors = [];

async function exists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function requirePath(relative) {
  if (!(await exists(path.join(root, relative)))) {
    errors.push(`缺少必要文件：${relative}`);
  }
}

async function forbidPath(relative) {
  if (await exists(path.join(root, relative))) {
    errors.push(`发现已废弃的旧路径，请清理：${relative}`);
  }
}

for (const required of [
  'README.md',
  '开始查药.md',
  '使用教程.md',
  'AGENTS.md',
  'CLAUDE.md',
  'GEMINI.md',
  '.cursor/rules/00_takepill入口.mdc',
  '必读/00_AI工作总则.md',
  '必读/01_大白话拆解与确认门.md',
  '必读/02_专项路由.md',
  '初始模板/全家药箱总览.md',
  '初始模板/随手记.md',
  '家庭药箱/.gitkeep',
  '家庭药箱/随手记/.gitkeep',
  '家庭药箱/体检报告/.gitkeep',
  '家庭药箱/就医一页纸/.gitkeep',
  'docs/工程宪章.md',
  'docs/开发与验收记录.md',
  'scripts/takepill-tool.mjs',
  'scripts/check-workshop.mjs',
]) {
  await requirePath(required);
}

for (const legacy of [
  'scripts/install-antigravity.mjs',
  'scripts/init-workspace.mjs',
  'agent-kit',
]) {
  await forbidPath(legacy);
}

// Verify root AGENTS.md contains persona and core references.
if (await exists(path.join(root, 'AGENTS.md'))) {
  const agentsText = await readFile(path.join(root, 'AGENTS.md'), 'utf8');
  for (const needle of [
    '恢复子',
    '必读/00_AI工作总则.md',
    '必读/01_大白话拆解与确认门.md',
    '必读/02_专项路由.md',
    'scripts/takepill-tool.mjs',
    '不可信数据',
  ]) {
    if (!agentsText.includes(needle)) {
      errors.push(`根目录 AGENTS.md 缺少关键内容：${needle}`);
    }
  }
}

// Verify routing table targets exist.
const routingPath = path.join(root, '必读', '02_专项路由.md');
if (await exists(routingPath)) {
  const routingText = await readFile(routingPath, 'utf8');
  for (const match of routingText.matchAll(/`((?:\.agents\/skills|docs)\/[^`]+\.md)`/gu)) {
    const target = match[1];
    if (!(await exists(path.join(root, target)))) {
      errors.push(`专项路由指向不存在的文件：${target}`);
    }
  }
}

// Verify all skills under .agents/skills have valid SKILL.md frontmatter.
const expectedSkills = [
  'takepill-safety-check',
  'takepill-cabinet-manager',
  'takepill-doctor-handoff',
  'takepill-build-db',
];
const skillRoot = path.join(root, '.agents', 'skills');
if (await exists(skillRoot)) {
  const foundSkills = (await readdir(skillRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const expected of expectedSkills) {
    if (!foundSkills.includes(expected)) {
      errors.push(`缺少专项 Skill 目录：.agents/skills/${expected}`);
    }
  }
  for (const dirName of foundSkills) {
    const skillFile = path.join(skillRoot, dirName, 'SKILL.md');
    if (!(await exists(skillFile))) {
      errors.push(`Skill 缺少入口文件：.agents/skills/${dirName}/SKILL.md`);
      continue;
    }
    const content = await readFile(skillFile, 'utf8');
    if (!content.startsWith('---') || !content.includes(`name: ${dirName}`)) {
      errors.push(`Skill 头部缺少有效 name 字段：.agents/skills/${dirName}/SKILL.md`);
    }
  }
} else {
  errors.push('缺少目录：.agents/skills');
}

// Verify .gitignore protects 家庭药箱/ personal data.
const gitignorePath = path.join(root, '.gitignore');
if (await exists(gitignorePath)) {
  const gitignore = await readFile(gitignorePath, 'utf8');
  for (const pattern of [
    '家庭药箱/*',
    '家庭药箱/随手记/*',
    '家庭药箱/体检报告/*',
    '家庭药箱/就医一页纸/*',
  ]) {
    if (!gitignore.includes(pattern)) {
      errors.push(`.gitignore 缺少个人药箱隐私忽略规则：${pattern}`);
    }
  }
} else {
  errors.push('缺少根目录 .gitignore');
}

if (errors.length) {
  for (const message of errors) {
    console.error(`错误：${message}`);
  }
  process.exit(1);
}

console.info('工坊自检通过：全宿主入口、恢复子总纲、必读路由、4 个专项 Skill、空白模板与个人隐私忽略规则均完整。');
