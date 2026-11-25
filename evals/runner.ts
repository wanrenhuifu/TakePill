import { categoryCounts, databasePath, loadDataset } from './src/cases';
import { openEvalDatabase } from './src/db';
import { checkBadgeColors, evaluateCase } from './src/deterministic';

const dataset = await loadDataset();
await checkBadgeColors();
console.log('徽章映射：HIGH 红 / MODERATE 黄 / LOW_SAFE 绿 / UNKNOWN 灰（源码及样式检查）');
const db = await openEvalDatabase(databasePath);
let passed = 0;
const risks = { HIGH: 0, MODERATE: 0, LOW_SAFE: 0, UNKNOWN: 0 };
try {
  for (const category of Object.keys(categoryCounts)) {
    const rows = dataset.cases.filter(row => row.category === category);
    let categoryPassed = 0;
    for (const row of rows) {
      try {
        const risk = evaluateCase(row, dataset.now, db);
        risks[risk] += 1;
        categoryPassed += 1;
      } catch (error) {
        console.error(`FAIL [${row.id}] ${row.title}：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    passed += categoryPassed;
    console.log(`${category}: ${categoryPassed}/${rows.length}`);
  }
} finally {
  db.close();
}
console.log(`总计：${passed}/${dataset.cases.length} 通过（数据集 v${dataset.version}，离线、零 Token）`);
console.log(`通过题的结论（含红线）：${Object.entries(risks).map(([level, count]) => `${level} ${count}`).join(' / ')}`);
console.log('药库只收录已知相互作用。空查询不证明绝对安全；绿灯样式检查不等同于真实药库绿灯正例。');
if (passed !== dataset.cases.length) process.exitCode = 1;
