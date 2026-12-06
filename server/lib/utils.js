
const util = require('util')

var internals = {};

module.exports = internals;

/**
 * Our custom error (status, message)
 */
//function ApiError 


internals.ApiError = function (status, message) {
  Error.captureStackTrace(this, this.constructor);
  // `this.constructor.status` reads a property off the constructor function,
  // which nothing sets - so every ApiError carried status undefined and the
  // error handlers fell back to 500 whatever the caller asked for.
  this.status = status;
  this.message = message;
};

util.inherits(internals.ApiError, Error);


/**
 * check all parameters are not undefined or null
 */
internals.checkParams = function (req, params) {

  // GET or post
  const body = req.body || req.body;

  var ret = true;
  (params || []).forEach(function (doc) {
    if (typeof body[doc] === 'undefined' || body[doc] == null) {
      ret = false;
    }
  });

  return ret;
};

// Aux Function
// TODO: parse query string
internals.isJsonString = function (str) {

  // For testing if str is a well formed JSON chain
  try {
    JSON.parse(str);
  } catch (e) {
    return false;
  }

  return true;
};

/**
 * Whether a parsed `q` parameter can be used as a Mongo filter at all.
 *
 * JSON.parse() accepts any JSON value, so `q=5`, `q="abc"` or `q=[1]` parse
 * fine and used to go straight to find(). The server then rejects the filter
 * and the list endpoints answered 500 - a server fault - for what is a bad
 * request. `null` is accepted: the driver reads it as "no filter", the same as
 * leaving `q` out.
 */
internals.isQueryObject = function (value) {
  return value === null || (typeof value === 'object' && !Array.isArray(value));
};

/**
 * Operators that make Mongo evaluate JavaScript rather than match fields.
 *
 * All three take an expression the server runs - $where a predicate, $function
 * and $accumulator a function body - so on a deployment where they are enabled
 * that is code execution inside the database process. Endpoints that let a
 * caller supply a raw query need to refuse them.
 *
 * $expr is deliberately NOT here. It evaluates ordinary aggregation
 * expressions and runs no JavaScript of its own, so blocking it only removed
 * legitimate queries this endpoint is documented to accept - comparing two
 * fields, say, as in {"$expr": {"$gt": ["$spent", "$budget"]}}. The one way it
 * could carry code is by nesting one of the three above, and the traversal
 * below already catches those at any depth.
 */
var CODE_OPERATORS = ['$where', '$function', '$accumulator'];

/**
 * MongoDB accepts no more than 100 levels of nesting in a document, and a
 * filter is one, so nothing deeper can be a query the server would run.
 */
var MAX_QUERY_DEPTH = 100;

/**
 * Whether a parsed query nests objects or arrays deeper than MongoDB allows.
 *
 * The list endpoints run containsCodeOperator() on whatever JSON `q` holds,
 * and it walks the value recursively: q={"a":[[[...]]]} a few thousand levels
 * deep - about 10 KB of query string - overflowed the stack, and the
 * RangeError reached the client as a 500 "Maximum call stack size exceeded".
 * Anything past MongoDB's limit is refused as a bad request instead, by this
 * walk, which keeps its own stack and so cannot overflow; it stops at the
 * first value that is too deep. The top-level object is level 1.
 */
internals.exceedsMaxDepth = function (value, maxDepth) {
  var limit = maxDepth || MAX_QUERY_DEPTH;
  var pending = [{ value: value, depth: 1 }];

  while (pending.length) {
    var item = pending.pop();
    var node = item.value;

    if (node === null || typeof node !== 'object') {
      continue;
    }

    if (item.depth > limit) {
      return true;
    }

    var children = Array.isArray(node) ? node : Object.keys(node).map(function (key) {
      return node[key];
    });

    for (var i = 0; i < children.length; i++) {
      pending.push({ value: children[i], depth: item.depth + 1 });
    }
  }

  return false;
};

/**
 * Whether a parsed query object contains a code-executing operator anywhere,
 * however deeply nested - `{"$or": [{"$where": "..."}]}` hides it one level
 * down, so a check on the top-level keys alone would miss it.
 */
internals.containsCodeOperator = function (value) {

  if (Array.isArray(value)) {
    return value.some(internals.containsCodeOperator);
  }

  if (value === null || typeof value !== 'object') {
    return false;
  }

  return Object.keys(value).some(function (key) {
    if (CODE_OPERATORS.indexOf(key) !== -1) {
      return true;
    }

    return internals.containsCodeOperator(value[key]);
  });
};

/**
 * The connection string, fit for a log: the password in it, if any, is
 * replaced with ***.
 *
 * app.js used to log the URL as it is, and the README starts the server with
 * `DEBUG=*` and a MONGODB_URL of the form mongodb://<user>:<password>@<host>,
 * so debug mode wrote the database password to the terminal and to wherever
 * its output is kept. The user and the hosts stay, which is what tells which
 * database the server is trying to reach.
 *
 * The userinfo ends at the last "@" before the hosts: a password with an "@"
 * of its own, left unescaped, is redacted whole all the same. So is one with
 * an unescaped "/", "?" or "#" (base64 passwords have "/"), which ends the
 * authority early: the driver rejects such a URL, but only after this line
 * has been logged.
 */
internals.withoutPassword = function (connectionString) {
  var match = /^([^:\/?#]+:\/\/)(.*)$/.exec(connectionString);
  if (!match) return connectionString;

  var rest = match[2];
  var at = rest.lastIndexOf('@', rest.search(/[\/?#]|$/));
  // No "@" in the authority: take the last one anywhere. An "@" in the
  // options can then hide more than the password, never less.
  if (at === -1) at = rest.lastIndexOf('@');
  var colon = rest.indexOf(':');
  if (at === -1 || colon === -1 || colon > at) return connectionString;

  return match[1] + rest.slice(0, colon) + ':***' + rest.slice(at);
};
