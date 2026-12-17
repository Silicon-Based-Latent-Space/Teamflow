-- CreateEnum
CREATE TYPE "ImProvider" AS ENUM ('FEISHU', 'WECOM', 'QQ', 'WECHAT_CLAWBOT');

-- CreateEnum
CREATE TYPE "ImBindingStatus" AS ENUM ('ACTIVE', 'PENDING_ACTIVATION', 'NEEDS_RELOGIN');

-- CreateTable
CREATE TABLE "user_im_bindings" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "provider" "ImProvider" NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "status" "ImBindingStatus" NOT NULL DEFAULT 'ACTIVE',
    "config_cipher" TEXT NOT NULL,
    "state_cipher" TEXT,
    "target_hint" TEXT NOT NULL,
    "last_error_code" TEXT,
    "last_error_at" TIMESTAMPTZ(3),
    "last_delivered_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "user_im_bindings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "user_im_bindings_provider_enabled_idx" ON "user_im_bindings"("provider", "enabled");

-- CreateIndex
CREATE UNIQUE INDEX "user_im_bindings_user_id_provider_key" ON "user_im_bindings"("user_id", "provider");

-- AddForeignKey
ALTER TABLE "user_im_bindings" ADD CONSTRAINT "user_im_bindings_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
