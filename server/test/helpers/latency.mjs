// Adds a fixed delay to every D1 round trip (first/all/run/batch) so a request's wall time divided by the delay
// is the number of round trips on its critical path: the cost of each D1 query crossing the Atlantic.
export function withLatency(env, ms) {
  const wait = () => new Promise(resolve => setTimeout(resolve, ms));
  const prepare = env.DB.prepare.bind(env.DB), batch = env.DB.batch.bind(env.DB);
  env.DB.prepare = sql => {
    const statement = prepare(sql);
    for (const method of ['first', 'all', 'run']) {
      const original = statement[method].bind(statement);
      statement[method] = async (...args) => { await wait(); return original(...args); };
    }
    return statement;
  };
  env.DB.batch = async statements => { await wait(); return batch(statements); };
  return env;
}
