import { NextRequest, NextResponse } from "next/server"
import { requirePharmacyTenant } from "@/lib/api-auth"
import { supabaseAdmin } from "@/lib/supabase/admin"
import { hashPassword, verifyPassword, validateNewPassword } from "@synapse/auth"

export async function POST(request: NextRequest) {
  try {
    const auth = await requirePharmacyTenant()
  if (!auth.ok) return auth.response
  const { session, tenantId } = auth

    const { currentPassword, newPassword } = await request.json()

    if (!currentPassword || !newPassword) {
      return NextResponse.json({ error: "Missing required fields" }, { status: 400 })
    }

    const strength = await validateNewPassword(newPassword)
    if (!strength.valid) {
      return NextResponse.json({ error: strength.errors.join(". ") }, { status: 400 })
    }

    const { data: profile, error: profileError } = await supabaseAdmin
      .from("profiles")
      .select("password_hash")
      .eq("id", session.userId)
      .single()

    if (profileError || !profile) {
      return NextResponse.json({ error: "User not found" }, { status: 404 })
    }

    if (profile.password_hash) {
      const valid = await verifyPassword(currentPassword, profile.password_hash)
      if (!valid) {
        return NextResponse.json({ error: "Current password is incorrect" }, { status: 400 })
      }
    } else {
      // Lazy migration: user still on Supabase Auth — verify via admin
      const { error: verifyError } = await supabaseAdmin.auth.signInWithPassword({
        email: session.email,
        password: currentPassword,
      })
      if (verifyError) {
        return NextResponse.json({ error: "Current password is incorrect" }, { status: 400 })
      }
    }

    const newHash = await hashPassword(newPassword)

    const { error: updateError } = await supabaseAdmin
      .from("profiles")
      .update({ password_hash: newHash, must_change_password: false })
      .eq("id", session.userId)

    if (updateError) {
      console.error("Update password error:", updateError)
      return NextResponse.json({ error: "Failed to update password" }, { status: 500 })
    }

    await supabaseAdmin
      .from("pharmacy_user_settings")
      .update({ must_change_password: false })
      .eq("profile_id", session.userId)

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error("Change password error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
