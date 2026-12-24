import { auth } from "@/auth";
import { requireSuperAdmin } from "@/lib/admin-auth";
import { db } from "@/lib/db";
import { featureFlags, auditLogs } from "@/lib/db/schema";
import { pauseKey } from "@/lib/order-maintenance";
import { withMemberLock } from "@/lib/orders/serialize";

export async function POST(req: Request) {
  const session=await auth();
  const denied=requireSuperAdmin(session);
  if(denied) return denied;
  if(process.env.APP_ENV!=="staging") return new Response(null,{status:403});
  const data=await req.json().catch(()=>null);
  if(typeof data?.enabled!=="boolean") return new Response(null,{status:400});
  try {
    await withMemberLock(pauseKey,async tx=>{
      const values={enabled:data.enabled,updatedAt:new Date(),updatedBy:session!.user.id};
      await tx.insert(featureFlags).values({key:pauseKey,...values}).onConflictDoUpdate({target:featureFlags.key,set:values});
      await tx.insert(auditLogs).values({actorId:session!.user.id,actorRole:"admin",action:"toggle_feature_flag",
        targetType:"feature_flag",targetId:pauseKey,afterValue:JSON.stringify({enabled:data.enabled})});
    });
    return Response.json({ok:true});
  } catch { return new Response(null,{status:503}); }
}
