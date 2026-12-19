-- Email and password signup: a pending signup waits in OtpChallenge until its emailed code is correct.
CREATE TYPE "OtpPurpose" AS ENUM ('GOOGLE', 'SIGNUP', 'LOGIN');

ALTER TABLE "OtpChallenge" ADD COLUMN "purpose" "OtpPurpose" NOT NULL DEFAULT 'GOOGLE',
ADD COLUMN "passwordHash" TEXT,
ALTER COLUMN "googleId" DROP NOT NULL;
