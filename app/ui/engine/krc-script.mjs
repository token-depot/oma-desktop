export function makeKrcScript(k,publicKey,payloadJson,networkId){
const enc=new TextEncoder(),pub=new k.PublicKey(publicKey);
    const script = new k.ScriptBuilder()
      .addData(pub.toXOnlyPublicKey().toString())
      .addOp(k.Opcodes.OpCheckSig)
      .addOp(k.Opcodes.OpFalse)
      .addOp(k.Opcodes.OpIf)
      .addData(enc.encode('kasplex'))
      .addI64(0n)
      .addData(enc.encode(payloadJson))
      .addOp(k.Opcodes.OpEndIf);

    const p2shAddrObj = k.addressFromScriptPublicKey(script.createPayToScriptHashScript(), networkId);
    const p2shAddress = p2shAddrObj ? p2shAddrObj.toString() : '';

pub.free();p2shAddrObj?.free();return {script,p2shAddress};}
