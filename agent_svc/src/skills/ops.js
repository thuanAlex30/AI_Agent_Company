async function run(conn) {
  const { runSkill } = require('./_shared');
  return runSkill('ops', conn);
}
module.exports = { key: 'ops', run };
