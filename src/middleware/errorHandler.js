module.exports=(err,req,res,next)=>{
 if(res.headersSent)return next(err);
 let status=err.statusCode||500,message=err.isOperational?err.message:'An unexpected server error occurred.',code=err.code||'INTERNAL_ERROR';
 let fields;
 const databaseNetworkError=err.name==='MongoNetworkError'||err.name==='MongoServerSelectionError'||['ECONNRESET','ETIMEDOUT','EPIPE','ENETUNREACH','EHOSTUNREACH'].includes(err.code);
 if(databaseNetworkError){
  status=503;
  message='The database is temporarily unavailable. Please retry in a moment.';
  code='DATABASE_UNAVAILABLE';
 }
 if(err.code===11000){status=409;message='A record with this unique value already exists.';code='DUPLICATE_RECORD';}
 if(err.name==='ValidationError'||err.name==='CastError'||err.name==='StrictModeError'){
  status=400;message='The submitted data is invalid.';code='VALIDATION_ERROR';
  fields=err.name==='ValidationError'?Object.values(err.errors||{}).map(error=>error.path).filter(Boolean):[err.path].filter(Boolean);
 }
 if(err.name==='JsonWebTokenError'||err.name==='TokenExpiredError'){status=401;message='Invalid or expired access token.';code='INVALID_TOKEN';}
 if(err instanceof SyntaxError && err.status===400 && 'body' in err){status=400;message='Request body contains invalid JSON.';code='INVALID_JSON';}
 if(err.message==='Origin not allowed by CORS.'){status=403;message='This origin is not allowed.';code='CORS_ORIGIN_DENIED';}
 if(status>=500){
  if(!err.isOperational&&code!=='DATABASE_UNAVAILABLE')code='INTERNAL_ERROR';
  console.error(JSON.stringify({event:'api_error',requestId:req.requestId,method:req.method,path:req.path,errorName:err.name||'Error',errorCode:typeof err.code==='string'||typeof err.code==='number'?err.code:'INTERNAL_ERROR'}));
  if(process.env.NODE_ENV!=='production'&&err.stack)console.error(err.stack);
 }
 res.status(status).json({success:false,error:{code,message,requestId:req.requestId,...(fields?.length?{fields:[...new Set(fields)]}:{})}});
};
