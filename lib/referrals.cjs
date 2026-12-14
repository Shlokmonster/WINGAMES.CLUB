/**
 * Referral reward: 2% of a referred friend's winnings, paid once per referral.
 * The referral row is claimed (pending → completed) before any money moves, so a
 * retry or a second win can never pay the referrer twice.
 */
const { creditWallet } = require('./wallet.cjs');

const REFERRAL_RATE = 0.02;

async function processReferralRewards(supabase, userId, winAmount, roomCode = '') {
  try {
    if (!(winAmount > 0)) return;

    const { data: referral, error } = await supabase
      .from('referrals')
      .select('referrer_id, referral_code')
      .eq('referred_id', userId)
      .eq('status', 'pending')
      .maybeSingle();
    if (error || !referral) return;

    const rewardAmount = Math.floor(winAmount * REFERRAL_RATE);
    if (rewardAmount <= 0) return;

    const { data: claimed } = await supabase
      .from('referrals')
      .update({ status: 'completed' })
      .eq('referred_id', userId)
      .eq('referrer_id', referral.referrer_id)
      .eq('status', 'pending')
      .select('referred_id');
    if (!claimed || claimed.length === 0) return;

    const credit = await creditWallet(supabase, referral.referrer_id, rewardAmount);
    if (!credit.ok) {
      console.error('Referral credit failed; restoring referral to pending', credit);
      await supabase.from('referrals').update({ status: 'pending' }).eq('referred_id', userId).eq('referrer_id', referral.referrer_id);
      return;
    }

    const { data: profile } = await supabase.from('profiles').select('username').eq('id', userId).maybeSingle();
    const referredName = profile?.username || 'a friend';
    const now = new Date().toISOString();

    const { error: rewardError } = await supabase.from('referral_rewards').insert([{
      referrer_id: referral.referrer_id,
      referred_id: userId,
      amount: rewardAmount,
      created_at: now,
      referral_code: referral.referral_code,
      win_amount: winAmount,
      status: 'completed',
    }]);
    if (rewardError) console.error('Error creating referral reward record:', rewardError);

    const { error: txError } = await supabase.from('wallet_transactions').insert([{
      user_id: referral.referrer_id,
      amount: rewardAmount,
      type: 'referral',
      description: `Referral reward (${Math.round(REFERRAL_RATE * 100)}%) from ${referredName}'s win in match ${roomCode}`,
      status: 'approved',
      balance_after: credit.balance,
      created_at: now,
      metadata: { referred_id: userId, referred_username: referredName, referral_code: referral.referral_code, win_amount: winAmount, room_code: roomCode },
    }]);
    if (txError) console.error('Error creating referrer transaction record:', txError);
  } catch (error) {
    console.error('Error processing referral rewards:', error);
  }
}

module.exports = { processReferralRewards, REFERRAL_RATE };
