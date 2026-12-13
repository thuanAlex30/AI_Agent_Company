async function run(conn) {
  const { runSkill } = require('./_shared');
  return runSkill('hr', conn);
}
module.exports = { key: 'hr', run };
