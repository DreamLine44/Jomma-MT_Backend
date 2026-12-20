const AppError = require('../utils/AppError');
const { isValidObjectId } = require('../validators/commonValidators');

module.exports = (...params) => (req, res, next) => {
  for (const name of params) {
    if (req.params[name] !== undefined && !isValidObjectId(req.params[name])) {
      return next(new AppError(`Invalid ${name} parameter.`, 400, 'INVALID_ID'));
    }
  }
  next();
};
