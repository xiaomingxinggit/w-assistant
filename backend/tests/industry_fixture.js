const { createHash } = require('node:crypto');
const { collectRanking } = require('../src/collector/industry/collect');

const account = { account_name: 'chikoku鞋类旗舰店', account_id: '10001' };
const other = { account_name: 'chikoku官方旗舰店', account_id: '10002' };
const hashes = Object.fromEntries([account, other].map(({ account_name, account_id }) => [
    account_name, createHash('sha256').update(account_name + ':' + account_id).digest('hex')
]));

module.exports = { account, other, collectRanking: options => collectRanking(options, hashes) };
