'use strict';

// Runs async jobs one at a time, in order. A failed job does not stop later ones.
function createSerialQueue() {
  let last = Promise.resolve();
  return (job) => {
    const result = last.then(job);
    last = result.catch(() => {});
    return result;
  };
}

module.exports = { createSerialQueue };
