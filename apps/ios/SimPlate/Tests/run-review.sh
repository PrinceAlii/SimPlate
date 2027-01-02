#!/bin/zsh
# Runs the review UI tests that need no host, on seeded simulators of its own.
#
#   Tests/run-review.sh [iphone|ipad] [light|dark|ax]
#
# FULL=1 adds the calibration walk, which takes about 100 seconds at the default text size.
# SHARDS (default 1) splits the tests across that many cloned simulators. Each booted simulator takes several GB,
# and on a 24 GB Mac two shards were no faster than one and four were far slower. Raise it on a machine with more
# memory. OUT (default /tmp/simplate-review) receives the screenshots and logs. The script creates its own
# simulators and deletes them when it ends.
set -u
device=${1:-iphone} look=${2:-light} shards=${SHARDS:-1}
out=${OUT:-/tmp/simplate-review}/$device-$look
project=${0:A:h:h}
runtime=$(xcrun simctl list runtimes | grep '^iOS' | tail -1 | awk '{print $NF}')
case $device in
    iphone) model="iPhone 18 Pro" ;;
    ipad) model="iPad Pro 11-inch (M5)" ;;
    *) print -u2 "usage: $0 [iphone|ipad] [light|dark|ax]"; exit 2 ;;
esac
appearance=light size=large dark="" text=""
[[ $look == dark ]] && appearance=dark dark=dark
[[ $look == ax ]] && size=accessibility-large text=UICTContentSizeCategoryAccessibilityL

rm -rf $out && mkdir -p $out/shots $out/logs
created=()
trap 'for id in $created; do xcrun simctl delete $id >/dev/null 2>&1; done' EXIT
trap 'exit 130' INT TERM

base=$(xcrun simctl create "simplate-review-$$" "$model" $runtime) || exit 1
created+=($base)
xcodebuild build-for-testing -project $project/SimPlate.xcodeproj -scheme SimPlate -destination "id=$base" \
    -derivedDataPath ${OUT:-/tmp/simplate-review}/build > $out/logs/build.log 2>&1 ||
    { grep 'error:' $out/logs/build.log; exit 1 }
xcodebuild_test=(xcodebuild test-without-building -project $project/SimPlate.xcodeproj -scheme SimPlate
    -derivedDataPath ${OUT:-/tmp/simplate-review}/build -parallel-testing-enabled NO)
TEST_RUNNER_SIMPLATE_SEED_REVIEW=1 $xcodebuild_test -destination "id=$base" \
    -only-testing:SimPlateTests/ReviewFixtureSeeding > $out/logs/seed.log 2>&1 ||
    { print -u2 "seeding failed, see $out/logs/seed.log"; exit 1 }
(( shards > 1 )) && xcrun simctl shutdown $base

# Longest first onto the lightest shard. The weights are seconds; a new test counts as 15.
typeset -A weight=(testCalibrateThroughEditor 100 testPreviewOnCalibratedPlate 19 testWorkspaceApproach 19
    testDetails 11 testFlightList 8 testMissingPlate 6 testPairingScreens 13 testMarkup 13)
# The calibration walk takes longer than the rest together, so it runs only with FULL=1.
skip='^testE2E'
[[ ${FULL:-0} == 1 ]] || skip+='|^testCalibrateThroughEditor$'
names=()
for file in $project/Tests/SimPlateReviewUITests/*.swift; do
    class=${file:t:r}
    # testE2E needs a SimBridge host.
    for name in $(sed -nE 's/^    func (test[A-Za-z0-9_]*)\(.*/\1/p' $file | grep -vE $skip); do
        names+=("${weight[$name]:-15} $class/$name")
    done
done
typeset -a load tests
for i in {1..$shards}; do load[i]=0 tests[i]=""; done
for entry in ${(f)"$(print -l $names | sort -rn)"}; do
    best=1
    for (( i = 2; i <= shards; i++ )); do (( load[i] < load[best] )) && best=$i; done
    (( load[best] += ${entry%% *} ))
    tests[best]+=" -only-testing:SimPlateReviewUITests/${entry#* }"
done

for i in {1..$shards}; do
    [[ -z $tests[i] ]] && continue
    if (( shards > 1 )); then
        id=$(xcrun simctl clone $base "simplate-review-$$-$i") || exit 1
        created+=($id)
    else
        id=$base
    fi
    (
        xcrun simctl bootstatus $id -b >/dev/null
        xcrun simctl ui $id appearance $appearance
        xcrun simctl ui $id content_size $size
        env TEST_RUNNER_SIMPLATE_REVIEW_DIR=$out/shots TEST_RUNNER_SIMPLATE_REVIEW_CONFIG=$device-$look \
            TEST_RUNNER_SIMPLATE_REVIEW_APPEARANCE=$dark TEST_RUNNER_SIMPLATE_REVIEW_TEXT_SIZE=$text \
            TEST_RUNNER_SIMPLATE_REVIEW_ORIENTATION=landscape \
            $xcodebuild_test -destination "id=$id" -resultBundlePath $out/logs/shard-$i.xcresult ${=tests[i]} \
            > $out/logs/shard-$i.log 2>&1
    ) &
    pids+=($!)
done
failed=0
for pid in $pids; do wait $pid || failed=1; done
grep -h -E "^Test Case.*(passed|failed)|error: -" $out/logs/shard-*.log | sed 's|/.*UITests/||'
print "screenshots: $out/shots   time: ${SECONDS}s"
exit $failed
