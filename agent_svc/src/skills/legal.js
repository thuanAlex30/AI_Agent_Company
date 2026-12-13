async function run(conn) {
  const { runSkill } = require('./_shared');
  return runSkill('legal', conn);
}
module.exports = { key: 'legal', run };
