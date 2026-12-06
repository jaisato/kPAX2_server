var express = require('express');
var router = express.Router();

//DEL var ObjectId = require('mongodb').ObjectId;

const utils = require('../lib/utils');
const mongo = require('../lib/mongo');

const debug = require('debug')('app:games');

/**
 * Add a new game
 */
router.post('/:id', function (req, res) {
  var id = req.params.id;

  // check parameters
  //DEL if (!req.body.name || !req.body.owner) {
  if (!utils.checkParams(req, ['name', 'owner', 'category'])) {
    return sendError(400, 'Bad parameters', res);
  }

  // name is used as a query value below; an object such as {"$gt": ""} would be
  // read as an operator and then stored as the game's name.
  if (typeof req.body.name !== 'string') {
    return sendError(400, 'Bad parameters', res);
  }

  // The rest of the body goes into $set as is. owner and category are plain
  // identifiers that clients compare and filter on (/list?q={"owner":42}),
  // description is shown as text and tags is documented as a list; nothing
  // checked any of that, so {"owner": {"x": 1}} or {"tags": [{"a": 1}]} was
  // stored verbatim and the game no longer matched the filters written for it.
  // An object here can also carry "$"-prefixed or dotted keys, which the server
  // refuses inside $set - a client error that surfaced as a 500.
  if (!isValidGameBody(req.body)) {
    return sendError(400, 'Bad parameters', res);
  }

  // find game
  req.db.collection('games').findOne(
    { name: req.body.name },
    function (err, doc) {
      // if error, return 500
      if (err) return sendError(500, 'Error when db.findOne ' + err.message, res);

      // TODO check the user already exists and status == 1

      // the game object
      var game = {
        name: req.body.name,
        description: req.body.description || '',
        category: req.body.category,
        tags: normalizeTags(req.body.tags),
        owner: req.body.owner,
        updated_at: new Date()
      };

      // values to initialize if insert
      var gameOnInsert = {
        status: 1,
        nlikes: 0,
        created_at: game.updated_at
      };

      // create game. guid identifies a single game, so this is updateOne like
      // the other write paths here - update() is deprecated in driver 3.x and
      // gone in 4.x.
      req.db.collection('games').updateOne(
        { guid: id },
        {
          $set: game,
          $setOnInsert: gameOnInsert
        },
        { upsert: true },
        function (err, doc) {
          // if error, return 500
          if (err) return res.status(500).send('Error when db.insert ' + err.message);

          debug(game);
          res.jsonp(game);
        }
      );  // Insert
    }
  ); // find one
});

/**
 * list games under a FREE condition
 * if no parameter passed, all games ar listed
 * the 'q' query must be a valid JSON query condition in MongoBD format
 * endpoint method: GET
 * example : /games/list?q={"nlikes":{"$lt":15}}
 */
router.get('/list', function (req, res, next) {
  debug('GET /game/list');

  debug('games/list endpoint! Query Chain passed:', req.query.q);

  var gameQuery = {};
  if (req.query.q) {
    debug('Query condition:q=', req.query.q);

    try {
      gameQuery = JSON.parse(req.query.q);
    }
    catch (e) {
      debug(' Bad JSON format, NO Query Done!: NO records listed');
      gameQuery = { _id: null };
    }

    // Same guard as GET /users/list. This endpoint takes a Mongo query straight
    // from the query string by design - that is what it is for - but $where,
    // $function and $accumulator do not filter, they hand the server a
    // JavaScript expression to evaluate, which on a deployment with them
    // enabled is code execution inside the database process. The users endpoint
    // was given this check and this one was not, so /games/list was still
    // reachable the same way. Nothing documented here needs them: every example
    // ({"nlikes":{"$lt":15}} and the like) is plain field matching.
    // exceedsMaxDepth() first: containsCodeOperator() recurses, and a value
    // nested a few thousand levels deep overflowed the stack (a 500).
    if (!utils.isQueryObject(gameQuery) || utils.exceedsMaxDepth(gameQuery) || utils.containsCodeOperator(gameQuery)) {
      return res.status(400).send('Bad parameters');
    }
  };

  debug('JSON Query passed: ', gameQuery);

  // find game
  req.db.collection('games').find(
    gameQuery,
    function (err, cursor) {
      // if error, return 500
      if (err) return res.status(500).send('Error when db.find ' + err.message);

      // walk cursor
      var games = [];
      cursor.each(function (err, doc) {
        if (res.headersSent) return;
        if (err) return res.status(500).send('Error when reading query results');

        if (doc == null) {
          debug(games);
          return res.jsonp(games);
        }

        games.push(doc);
      });
    }
  );
});

//DEL
// /**
//  * list ONE game (by Id of the Game)
//  * parameter: game
//  * GET /game/:game
//  */
// router.get('/:id', function (req, res, next) {
//   var id = req.params.id;
//   debug(id);

//   // find game
//   req.db.collection('games').findOne(
//     { guid: id },
//     function (err, doc) {
//       // if error, return 500
//       if (err) return res.status(500).send('Error when db.findOne ' + err.message);

//       // Game not found
//       if (!doc) return res.status(404).send('Not found');

//       debug(doc);
//       return res.jsonp(doc);
//     }
//   );
// });

/**
 * list ONE game (by Id of the Game)
 * parameter: game
 * GET /game/:game
 */
router.get('/category/:id', function (req, res, next) {

  mongo.get(req, res, 'gameCategories', req.params.id, function (err, doc) {
    if (err) return;

    res.jsonp(doc);
  });
});



/**
 * list ONE game (by Id of the Game)
 * parameter: game
 * GET /game/:game
 */
router.get('/:id', function (req, res, next) {

  mongo.get(req, res, 'games', req.params.id, function (err, doc) {
    if (err) return;

    res.jsonp(doc);
  });
});

/**
 *
 * Set a GAME unavailable (status : '3' => deleted)
 * DELETE   /game/del
 * parameter:  game  (game id)
 *
 */
router.delete('/:id', function (req, res) {
  const id = req.params.id;

  // find game
  req.db.collection('games').findOne(
    { guid: id },
    function (err, doc) {
      // if error, return 500
      if (err) return res.status(500).send('Error when db.findOne ' + err.message);

      // Game not found
      if (!doc) return res.status(404).send('Not Found');

      // game found -- UPdate status: set to 3 => Deleted
      //
      // This was update(selector, doc, upsert, multi, cb) - the driver 1.x
      // positional form. The pinned driver 2.x reads the third argument as
      // `options` and the fourth as `callback`, so `true` was handed over as the
      // whole options object and the callback below was never a function the
      // driver would call. The update ran and returned a promise nobody
      // awaited, and since res.jsonp() lives in that callback the response was
      // never sent: the request simply hung until the client gave up. The game
      // did get marked deleted, so the caller had no way to tell a timeout from
      // a failure.
      //
      // updateOne with a real options object: guid identifies one game, and
      // upsert has no business here - the document was just confirmed to exist.
      req.db.collection('games').updateOne(
        { guid: id },
        { $set: { status: 3, updated_at: new Date() } },
        {},
        function (err, doc) {
          // if error, return 500
          if (err) return res.status(500).send('Error when db.update ' + err.message);

          debug(doc);
          res.jsonp(writeSummary(doc));
        }
      );  // update end
    }
  ); // find one
});

// **  like A (very complex nlike marker)

/**
 *  'VERY Complex' ADD like && Plus user / Date info
 *  POST  /game/:game_id/like
 *   Parameters:
        (in the URL) :   game       Game  identifier
         (in the body):   user        user identifier
 *  nlike ++
 *  additional info of user and date of 'like' added
 *  if the like is still market : do nothing
 *   if the like is new  : save user * date/time info + increases by ONe the like counter !
 *
 *  IF user ya tiene un like registrado , no se repite ni se incrementa el marcador de likes
 *  ELSE  se registra el usuario y fecha/hora del registro y se incremeta en uno el contador de likes
 */
router.post('/:game/like', function (req, res) {
  var gameId = req.params.game;
  var userId = req.body.user;

  debug('gameId:', gameId);
  debug('userId:', userId);

  // `user` goes into the query below as a value, so it has to be one. A JSON
  // body can make it an object instead - {"user": {"$ne": null}} - and Mongo
  // then reads it as an operator: in /like that matches any existing like and
  // reports the game as already liked, and in /unlike the $pull removes every
  // user's like at once while nlikes only drops by one.
  if (!req.params.game || typeof userId !== 'string' || !userId) {
    // 400 - bad request
    debug('** No Parameters. gameId & userId required');
    return res.status(400).send('Bad parameters. gameId & userId required ');
  }

  // find game
  req.db.collection('games').findOne(
    { guid: gameId },

    function (err, doc) {
      // if error, return 500
      if (err) return res.status(500).send('Error when db.findOne ' + err.message);

      // Game not found
      if (!doc) return res.status(404).send('Not found');

      // comprovam si l'usuari té ja aquest like enregistrat
      req.db.collection('games').findOne(
        { guid: gameId, 'ulike.uid': userId },
        function (err, docLike) {
          // if error, return 500
          if (err) return res.status(500).send('Error when db.findOne ' + err.message);

          // Already marked +1
          if (docLike) return res.jsonp(doc);

          // Same driver 1.x positional call as in DELETE /:id above: driver 2.x
          // takes the third argument as `options` and the fourth as `callback`,
          // so this callback never ran and the response was never sent. The
          // like was recorded and the request hung.
          //
          // The filter repeats "not liked yet": the findOne above and this write
          // are two round trips, and two concurrent likes from the same user
          // both used to pass the check and both increment nlikes, pushing the
          // user into ulike twice. With the condition in the filter the second
          // write matches nothing.
          req.db.collection('games').updateOne(
            { guid: gameId, 'ulike.uid': { $ne: userId } },
            {
              $inc: { nlikes: +1 },
              $push: { ulike: { uid: userId, date: new Date() } }
            },
            {},
            function (err, doc) {
              // if error, return 500
              if (err) return res.status(500).send('Error when db.update ' + err.message);

              debug(doc);
              res.jsonp(writeSummary(doc));
            }
          );  // update end
        }
      ); // FindOne  (gameId + userId)
    }
  ); // find one
});

//  like A end

router.post('/:game/unlike', function (req, res) {

  // unmark the LIKE of a game & // decrease the like marker by one
  // check parameters
  //req.params.game

  var gameId = req.params.game;
  var userId = req.body.user;

  debug('gameId:', gameId);
  debug('userId:', userId);

  // `user` goes into the query below as a value, so it has to be one. A JSON
  // body can make it an object instead - {"user": {"$ne": null}} - and Mongo
  // then reads it as an operator: in /like that matches any existing like and
  // reports the game as already liked, and in /unlike the $pull removes every
  // user's like at once while nlikes only drops by one.
  if (!req.params.game || typeof userId !== 'string' || !userId) {
    // 400 - bad request
    debug('** No Parameters. gameId & userId required');
    return res.status(400).send('Bad parameters. gameId & userId required ');
  }

  // find game
  req.db.collection('games').findOne(
    { guid: gameId },

    function (err, doc) {
      // if error, return 500
      if (err) return res.status(500).send('Error when db.findOne ' + err.message);

      // Game not found
      if (!doc) return res.status(404).send('Not found');

      // game found -- UPdate nlikes -1
      // comprovam si l'usuari té ja aquest like enregistrat
      req.db.collection('games').findOne(
        { guid: gameId, 'ulike.uid': userId },
        function (err, docLike) {
          // if error, return 500
          if (err) return res.status(500).send('Error when db.findOne ' + err.message);

          // If not document, user never marked +1
          if (!docLike) return res.jsonp(doc);

          // var userDateInfo = {'uid': userId, 'date': new Date()};
          //
          // The sibling like/delete routes were moved off the legacy update()
          // helper (deprecated in driver 3.x, removed in 4.x); this one was
          // left behind. It also answered its own TODO wrongly: guid
          // identifies exactly one game, so `multi: true` could only ever
          // match that same single document - it never did anything except
          // ask the server to keep looking. updateOne says what is meant.
          //
          // Filtering on the like itself makes the decrement conditional on
          // there being one to remove, so two concurrent unlikes cannot both
          // decrement and take nlikes below the number of likes (or below 0).
          req.db.collection('games').updateOne(
            { guid: gameId, 'ulike.uid': userId },
            {
              $inc: { nlikes: -1 },
              $pull: { ulike: { uid: userId } }
            },
            {},
            function (err, doc) {
              // if error, return 500
              if (err) return res.status(500).send('Error when db.update ' + err.message);

              debug(doc);
              res.jsonp(writeSummary(doc));
            }
          );
        }
      ); // FindOne  (gameId + userId)
    }
  ); // find one
});

//  UNlike  end



/**
 * Types accepted for the fields POST /:id stores.
 *
 * They follow what the Elgg frontend (kPAX_core's kpaxSrv::addGame) actually
 * sends: owner is the owner_guid - a number for a game just created, a string
 * when the entity was loaded from the database - and category comes from the
 * form as a string id. tags is the entity's metadata, which Elgg reads back as
 * an array with two or more tags, a plain string with exactly one and null with
 * none; normalizeTags() turns all three into an array.
 */
function isIdentifier (value) {
  return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
}

function isValidGameBody (body) {
  if (!isIdentifier(body.owner) || !isIdentifier(body.category)) {
    return false;
  }

  if (typeof body.description !== 'undefined' && body.description !== null &&
      typeof body.description !== 'string') {
    return false;
  }

  if (typeof body.tags !== 'undefined' && body.tags !== null && typeof body.tags !== 'string') {
    if (!Array.isArray(body.tags)) return false;
    if (!body.tags.every(function (tag) { return typeof tag === 'string'; })) return false;
  }

  return true;
}

function normalizeTags (tags) {
  if (typeof tags === 'string') return tags === '' ? [] : [tags];
  return tags || [];
}

/**
 * What DELETE /:id, /like and /unlike answer with once they have written: the
 * outcome of the update, and nothing else.
 *
 * They answered with the driver's write result as it came, and in driver 3.x
 * that object carries the connection the write went over. Every like, unlike
 * and delete told the client the address and port of the MongoDB server
 * ("address":"10.0.3.7:27017"), the connection id and its socket settings - on
 * an API that answers any origin. `result` is the server's raw reply, which on
 * a replica set also carries $clusterTime, opTime and electionId.
 *
 * The counts are copied out under the names they had, top level and under
 * `result`, so a client that read them goes on finding them.
 */
function writeSummary (r) {
  var result = (r && r.result) || {};
  var counts = { n: result.n, nModified: result.nModified, ok: result.ok };

  return Object.assign({ result: counts }, counts, {
    matchedCount: r && r.matchedCount,
    modifiedCount: r && r.modifiedCount,
    upsertedCount: r && r.upsertedCount,
    upsertedId: r && r.upsertedId
  });
}

/**
 *
 */
function sendError (status, message, res) {
  debug(status, '-', message);
  // This used to answer 400 'Bad parameters' whatever it was called with, so
  // a failed findOne in POST /:id - a server-side fault - reached the client as
  // "you sent something wrong", and the 500 it was called with was dropped.
  res.status(status).send(message);
}

module.exports = router;
  